import { env } from "../../config/env";
import { logger } from "../../config/logger";
import type {
  GoWebApiEnvelope,
  GoWebDefinitions,
  GoWebProfileAnswer,
  GoWebProfileQuestion,
  GoWebReconcileItem,
  GoWebReconcileResponse,
  GoWebRegisterInput,
  GoWebRegisterResultItem,
  GoWebSurveyQuotaInfo,
  GoWebSurveySummary,
  GoWebSurveyTargeting
} from "../../types/gowebsurveys.types";

const DEFAULT_DEFINITIONS_LIST =
  "getCountry,getLanguages,getSurveyStatus,getRedirectStatus,getStudytype,getDevicetype";
const REQUEST_TIMEOUT_MS = 30_000;
const QUOTA_BATCH_SIZE = 15;
const QUOTA_BATCH_CONCURRENCY = 4;

function isEmptyInventoryMessage(message?: string): boolean {
  const msg = String(message ?? "").toLowerCase();
  return (
    msg.includes("no survey") ||
    msg.includes("currently no") ||
    msg.includes("no record") ||
    msg.includes("no data") ||
    msg.includes("not found")
  );
}

export class GoWebSurveysService {
  private apiKey: string;
  private payloadId: string;
  private baseUrl: string;
  private definitionsCache: { data: GoWebDefinitions; expiresAt: number } | null = null;
  private profileQuestionsCache: { data: GoWebProfileQuestion[]; expiresAt: number } | null = null;
  private activeSurveysCache: { data: GoWebSurveySummary[]; expiresAt: number } | null = null;
  private activeSurveysInFlight: Promise<GoWebSurveySummary[]> | null = null;

  constructor(apiKey?: string, payloadId?: string, baseUrl?: string) {
    this.baseUrl = (baseUrl || env.GOWEB_API_BASE_URL || "https://api.gowebsurveys.com").replace(
      /\/$/,
      ""
    );
    this.apiKey = apiKey || env.GOWEB_API_KEY || "";
    this.payloadId = String(payloadId || env.GOWEB_PAYLOAD_ID || "").trim();
  }

  public setCredentials(apiKey: string, payloadId: string, baseUrl?: string): void {
    this.apiKey = apiKey.trim();
    this.payloadId = payloadId.trim();
    if (baseUrl) {
      this.baseUrl = baseUrl.trim().replace(/\/$/, "");
    }
    this.definitionsCache = null;
    this.profileQuestionsCache = null;
    this.activeSurveysCache = null;
    this.activeSurveysInFlight = null;
  }

  public getApiKey(): string {
    return this.apiKey;
  }

  public getPayloadId(): string {
    return this.payloadId;
  }

  public getBaseUrl(): string {
    return this.baseUrl;
  }

  private async request<T extends GoWebApiEnvelope>(
    path: string,
    options: {
      method?: "GET" | "POST";
      body?: unknown;
      allowEmptyStatusZero?: boolean;
      timeoutMs?: number;
    } = {}
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const method = options.method || "GET";
    const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;

    const headers: Record<string, string> = {
      Authorization: this.apiKey,
      payload: this.payloadId,
      Accept: "application/json"
    };

    const init: RequestInit = {
      method,
      headers,
      signal: AbortSignal.timeout(timeoutMs)
    };
    if (method === "POST") {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.body ?? {});
    }

    let res: Response;
    try {
      res = await fetch(url, init);
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "TimeoutError") {
        throw new Error(`GoWebSurveys request timed out after ${timeoutMs / 1000}s`);
      }
      throw err;
    }

    const text = await res.text();
    let json: T | null = null;
    try {
      json = text ? (JSON.parse(text) as T) : null;
    } catch {
      throw new Error(`GoWebSurveys invalid JSON response (HTTP ${res.status})`);
    }

    if (!res.ok && (!json || json.apiStatus !== 1)) {
      throw new Error(
        json?.apiMessages || `GoWebSurveys HTTP ${res.status}: ${res.statusText}`
      );
    }

    if (!json) {
      throw new Error("GoWebSurveys returned an empty response");
    }

    if (json.apiStatus !== undefined && Number(json.apiStatus) !== 1) {
      if (options.allowEmptyStatusZero && res.ok && isEmptyInventoryMessage(json.apiMessages)) {
        return json;
      }
      throw new Error(json.apiMessages || "GoWebSurveys API returned an error");
    }

    return json;
  }

  public async testConnection(): Promise<{
    connected: boolean;
    validKey: boolean;
    message: string;
    countryCount: number;
    languageCount: number;
    surveyCount: number;
    definitions: GoWebDefinitions;
  }> {
    try {
      const [defsResult, surveysResult] = await Promise.allSettled([
        this.getDefinitions(),
        this.getActiveSurveys()
      ]);

      if (defsResult.status === "rejected" && surveysResult.status === "rejected") {
        const msg =
          surveysResult.reason instanceof Error
            ? surveysResult.reason.message
            : String(surveysResult.reason);
        return {
          connected: false,
          validKey: false,
          message: msg,
          countryCount: 0,
          languageCount: 0,
          surveyCount: 0,
          definitions: {}
        };
      }

      const definitions = defsResult.status === "fulfilled" ? defsResult.value : {};
      const validKey = surveysResult.status === "fulfilled";
      const surveyCount = validKey ? surveysResult.value.length : 0;
      const message = validKey
        ? surveyCount === 0
          ? "Connected to GoWebSurveys exchange (0 active surveys available)"
          : "Connected to GoWebSurveys Suppliers API"
        : `Definitions reachable, but survey auth failed: ${
            surveysResult.reason instanceof Error
              ? surveysResult.reason.message
              : String(surveysResult.reason)
          }`;

      return {
        connected: true,
        validKey,
        message,
        countryCount: definitions.countries?.length ?? 0,
        languageCount: definitions.languages?.length ?? 0,
        surveyCount,
        definitions
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`GoWebSurveys testConnection failed: ${msg}`);
      return {
        connected: false,
        validKey: false,
        message: msg,
        countryCount: 0,
        languageCount: 0,
        surveyCount: 0,
        definitions: {}
      };
    }
  }

  public async getDefinitions(objectList = DEFAULT_DEFINITIONS_LIST): Promise<GoWebDefinitions> {
    if (
      objectList === DEFAULT_DEFINITIONS_LIST &&
      this.definitionsCache &&
      Date.now() < this.definitionsCache.expiresAt
    ) {
      return this.definitionsCache.data;
    }

    const res = await this.request<GoWebApiEnvelope & { Definitions?: GoWebDefinitions }>(
      "/suppliers/v2/Definitions/",
      {
        method: "POST",
        body: { objectList }
      }
    );

    const defs = res.Definitions ?? {};
    if (objectList === DEFAULT_DEFINITIONS_LIST) {
      this.definitionsCache = { data: defs, expiresAt: Date.now() + 30 * 60 * 1000 };
    }
    return defs;
  }

  public async getProfileQuestions(): Promise<GoWebProfileQuestion[]> {
    if (this.profileQuestionsCache && Date.now() < this.profileQuestionsCache.expiresAt) {
      return this.profileQuestionsCache.data;
    }

    const res = await this.request<
      GoWebApiEnvelope & { qualification?: GoWebProfileQuestion[] }
    >("/suppliers/v2/getProfileQuetions", { method: "GET" });

    const list = Array.isArray(res.qualification) ? res.qualification : [];
    this.profileQuestionsCache = { data: list, expiresAt: Date.now() + 30 * 60 * 1000 };
    return list;
  }

  public async getProfileAnswers(profileQuestionKey: string): Promise<GoWebProfileAnswer[]> {
    const res = await this.request<
      GoWebApiEnvelope & { qualificationAnswer?: GoWebProfileAnswer[] }
    >("/suppliers/v2/getProfileAnswer", {
      method: "POST",
      body: { profileQuestionKey }
    });

    return Array.isArray(res.qualificationAnswer) ? res.qualificationAnswer : [];
  }

  public async getActiveSurveys(forceRefresh = false): Promise<GoWebSurveySummary[]> {
    if (!forceRefresh && this.activeSurveysCache && Date.now() < this.activeSurveysCache.expiresAt) {
      return this.activeSurveysCache.data;
    }
    if (!forceRefresh && this.activeSurveysInFlight) {
      return this.activeSurveysInFlight;
    }

    const req = (async () => {
      const res = await this.request<GoWebApiEnvelope & { surveys?: GoWebSurveySummary[] }>(
        "/suppliers/v2/surveys",
        { method: "GET", allowEmptyStatusZero: true }
      );
      const list = Array.isArray(res.surveys) ? res.surveys : [];
      this.activeSurveysCache = { data: list, expiresAt: Date.now() + 30_000 };
      return list;
    })();

    this.activeSurveysInFlight = req;
    try {
      return await req;
    } finally {
      if (this.activeSurveysInFlight === req) {
        this.activeSurveysInFlight = null;
      }
    }
  }

  public async getSurveyQualification(surveyId: number | string): Promise<GoWebSurveyTargeting> {
    const res = await this.request<
      GoWebApiEnvelope & { targeting?: GoWebSurveyTargeting | unknown[] }
    >("/suppliers/v2/getQualification", {
      method: "POST",
      body: { surveyID: Number(surveyId) || surveyId },
      allowEmptyStatusZero: true
    });

    if (res.targeting && !Array.isArray(res.targeting) && typeof res.targeting === "object") {
      return res.targeting as GoWebSurveyTargeting;
    }
    return {};
  }

  /**
   * Fetch quota & status for up to N surveys (chunked in batches of 10 with bounded parallelism).
   */
  public async getQuotaStatus(
    surveyIds: Array<number | string>
  ): Promise<GoWebSurveyQuotaInfo[]> {
    const cleanIds = Array.from(
      new Set(surveyIds.map((id) => String(id).trim()).filter(Boolean))
    );
    if (cleanIds.length === 0) return [];

    const batches: string[][] = [];
    for (let i = 0; i < cleanIds.length; i += QUOTA_BATCH_SIZE) {
      batches.push(cleanIds.slice(i, i + QUOTA_BATCH_SIZE));
    }

    const results: GoWebSurveyQuotaInfo[] = [];
    for (let i = 0; i < batches.length; i += QUOTA_BATCH_CONCURRENCY) {
      const slice = batches.slice(i, i + QUOTA_BATCH_CONCURRENCY);
      const responses = await Promise.allSettled(
        slice.map((batch) =>
          this.request<GoWebApiEnvelope & { surveyInfo?: GoWebSurveyQuotaInfo[] }>(
            "/suppliers/v2/quotaStatus",
            {
              method: "POST",
              body: { surveyIDs: batch.join(",") },
              allowEmptyStatusZero: true,
              timeoutMs: 35_000
            }
          )
        )
      );
      for (const settled of responses) {
        if (settled.status === "fulfilled" && Array.isArray(settled.value.surveyInfo)) {
          results.push(...settled.value.surveyInfo);
        }
      }
    }
    return results;
  }

  public async registerEntryLink(
    input: GoWebRegisterInput
  ): Promise<GoWebRegisterResultItem | null> {
    const res = await this.request<
      GoWebApiEnvelope & { surveyInfo?: GoWebRegisterResultItem[] }
    >("/suppliers/v2/register", {
      method: "POST",
      body: {
        surveyID: Number(input.surveyID) || input.surveyID,
        SuccessLink: input.SuccessLink,
        disQualifiedLink: input.disQualifiedLink,
        TermLink: input.TermLink,
        OverQuotaLink: input.OverQuotaLink,
        useStaticLink: input.useStaticLink ?? 0
      }
    });

    if (Array.isArray(res.surveyInfo) && res.surveyInfo.length > 0) {
      return res.surveyInfo[0];
    }
    return null;
  }

  public async registerMultipleEntryLinks(
    inputs: GoWebRegisterInput[]
  ): Promise<GoWebRegisterResultItem[]> {
    if (inputs.length === 0) return [];
    const results: GoWebRegisterResultItem[] = [];
    for (let i = 0; i < inputs.length; i += 100) {
      const chunk = inputs.slice(i, i + 100);
      const res = await this.request<
        GoWebApiEnvelope & { surveyInfo?: GoWebRegisterResultItem[] }
      >("/suppliers/v2/registerMultiple", {
        method: "POST",
        body: {
          Surveys: chunk.map((item) => ({
            surveyID: Number(item.surveyID) || item.surveyID,
            SuccessLink: item.SuccessLink,
            disQualifiedLink: item.disQualifiedLink,
            TermLink: item.TermLink,
            OverQuotaLink: item.OverQuotaLink,
            useStaticLink: item.useStaticLink ?? 0
          }))
        }
      });
      if (Array.isArray(res.surveyInfo)) {
        results.push(...res.surveyInfo);
      }
    }
    return results;
  }

  public async reconcileList(surveyId: number | string): Promise<GoWebReconcileResponse> {
    const res = await this.request<
      GoWebApiEnvelope & {
        TotalRecords?: number;
        PONumber?: string;
        reconcileID?: Record<string, GoWebReconcileItem> | GoWebReconcileItem[];
      }
    >("/suppliers/v2/reconcileList", {
      method: "POST",
      body: { surveyID: Number(surveyId) || surveyId },
      allowEmptyStatusZero: true
    });

    let records: GoWebReconcileItem[] = [];
    if (Array.isArray(res.reconcileID)) {
      records = res.reconcileID;
    } else if (res.reconcileID && typeof res.reconcileID === "object") {
      records = Object.values(res.reconcileID);
    }

    return {
      TotalRecords: Number(res.TotalRecords ?? records.length),
      PONumber: res.PONumber,
      records
    };
  }
}

export const goWebSurveysService = new GoWebSurveysService();
