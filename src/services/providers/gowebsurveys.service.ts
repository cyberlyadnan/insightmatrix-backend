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

export class GoWebSurveysService {
  private apiKey: string;
  private payloadId: string;
  private baseUrl: string;
  private definitionsCache: { data: GoWebDefinitions; expiresAt: number } | null = null;
  private profileQuestionsCache: { data: GoWebProfileQuestion[]; expiresAt: number } | null = null;

  constructor(apiKey?: string, payloadId?: string, baseUrl?: string) {
    this.baseUrl = (baseUrl || env.GOWEB_API_BASE_URL || "https://staging.gowebsurveys.com").replace(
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
    options: { method?: "GET" | "POST"; body?: unknown } = {}
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const method = options.method || "GET";

    const headers: Record<string, string> = {
      Authorization: this.apiKey,
      payload: this.payloadId,
      Accept: "application/json"
    };

    const init: RequestInit = { method, headers };
    if (method === "POST") {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.body ?? {});
    }

    const res = await fetch(url, init);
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
      const definitions = await this.getDefinitions();
      let validKey = true;
      let surveyCount = 0;
      let message = "Connected to GoWebSurveys Suppliers API";

      try {
        const surveys = await this.getActiveSurveys();
        surveyCount = surveys.length;
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        validKey = false;
        message = `Definitions reachable, but survey auth failed: ${errMsg}`;
      }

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

  public async getActiveSurveys(): Promise<GoWebSurveySummary[]> {
    const res = await this.request<GoWebApiEnvelope & { surveys?: GoWebSurveySummary[] }>(
      "/suppliers/v2/surveys",
      { method: "GET" }
    );
    return Array.isArray(res.surveys) ? res.surveys : [];
  }

  public async getSurveyQualification(surveyId: number | string): Promise<GoWebSurveyTargeting> {
    const res = await this.request<
      GoWebApiEnvelope & { targeting?: GoWebSurveyTargeting | unknown[] }
    >("/suppliers/v2/getQualification", {
      method: "POST",
      body: { surveyID: Number(surveyId) || surveyId }
    });

    if (res.targeting && !Array.isArray(res.targeting) && typeof res.targeting === "object") {
      return res.targeting as GoWebSurveyTargeting;
    }
    return {};
  }

  /**
   * Fetch quota & status for up to N surveys (automatically chunked in batches of 25 per API limit).
   */
  public async getQuotaStatus(
    surveyIds: Array<number | string>
  ): Promise<GoWebSurveyQuotaInfo[]> {
    const cleanIds = Array.from(
      new Set(surveyIds.map((id) => String(id).trim()).filter(Boolean))
    );
    if (cleanIds.length === 0) return [];

    const results: GoWebSurveyQuotaInfo[] = [];
    for (let i = 0; i < cleanIds.length; i += 25) {
      const batch = cleanIds.slice(i, i + 25);
      const res = await this.request<
        GoWebApiEnvelope & { surveyInfo?: GoWebSurveyQuotaInfo[] }
      >("/suppliers/v2/quotaStatus", {
        method: "POST",
        body: { surveyIDs: batch.join(",") }
      });
      if (Array.isArray(res.surveyInfo)) {
        results.push(...res.surveyInfo);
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
    const res = await this.request<
      GoWebApiEnvelope & { surveyInfo?: GoWebRegisterResultItem[] }
    >("/suppliers/v2/registerMultiple", {
      method: "POST",
      body: {
        Surveys: inputs.map((item) => ({
          surveyID: Number(item.surveyID) || item.surveyID,
          SuccessLink: item.SuccessLink,
          disQualifiedLink: item.disQualifiedLink,
          TermLink: item.TermLink,
          OverQuotaLink: item.OverQuotaLink,
          useStaticLink: item.useStaticLink ?? 0
        }))
      }
    });

    return Array.isArray(res.surveyInfo) ? res.surveyInfo : [];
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
      body: { surveyID: Number(surveyId) || surveyId }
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
