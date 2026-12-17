import { Types } from "mongoose";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { ApiError } from "../../utils/ApiError";
import { PanelSurvey } from "../../models/PanelSurvey";
import { SurveyCompany } from "../../models/SurveyCompany";
import { VendorSurveyAllocation } from "../../models/VendorSurveyAllocation";
import type {
  GoWebDefinitions,
  GoWebQuotaCell,
  GoWebRegisterResultItem,
  GoWebSurveyQuotaInfo,
  GoWebSurveySummary,
  GoWebSurveyTargeting
} from "../../types/gowebsurveys.types";
import { generatePublicSurveyName } from "../../utils/panel-survey-name";
import { goWebSurveysService } from "./gowebsurveys.service";

export interface GoWebSyncOptions {
  autoActivate?: boolean;
  defaultStatus?: "draft" | "active" | "paused";
  syncQualifications?: boolean;
  surveyAudience?: "public" | "internal" | "private";
  callbackOrigin?: string;
}

export interface GoWebSyncResult {
  totalRemote: number;
  created: number;
  updated: number;
  failed: number;
  errors: string[];
  importedSurveyIds?: Record<string, string>;
}

export interface GoWebRemoteSurveyWithStatus extends GoWebSurveySummary {
  surveyIDNum: number;
  surveyName: string;
  cpiNum: number;
  loiNum: number;
  irNum: number;
  targetCountNum: number;
  remoteStatusCode?: string;
  remoteStatusLabel?: string;
  liveRemainingQuota?: number;
  quotaCount?: number;
  isImported: boolean;
  localSurveyId?: string;
  localStatus?: string;
  localRemainingQuota?: number;
  localExternalSurveyUrl?: string;
}

export interface GoWebNormalizedQualification {
  questionKey: string;
  questionTitle: string;
  type: "range" | "options";
  options: string[];
  ranges?: Array<{ min: string | number; max: string | number }>;
}

export interface GoWebNormalizedQuotaGroup {
  quotaId: string;
  label: string;
  remainingQuota: number;
  conditions: Array<{
    questionKey: string;
    answerKey?: string;
    text: string;
  }>;
}

export interface GoWebSurveyFullDetails {
  survey: GoWebRemoteSurveyWithStatus;
  qualifications: GoWebNormalizedQualification[];
  quotas: GoWebNormalizedQuotaGroup[];
  registeredEntryUrl?: string | null;
}

const REMOTE_STATUS_MAP: Record<
  string,
  { label: string; local: "draft" | "active" | "paused" | "completed" }
> = {
  "1": { label: "Testing", local: "draft" },
  "2": { label: "Running", local: "active" },
  "3": { label: "On Hold", local: "paused" },
  "5": { label: "Closed", local: "completed" }
};

function sanitizeEntryUrl(rawUrl: string): string {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    // Remove unfilled optional macro params so supplier routing stays clean
    for (const [k, v] of Array.from(parsed.searchParams.entries())) {
      if (k.toLowerCase() !== "pid" && /\{\{.+\}\}/.test(v)) {
        parsed.searchParams.delete(k);
      }
    }
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

function buildSurveyName(remote: GoWebSurveySummary): string {
  const id = String(remote.surveyID ?? "").trim();
  const brief = String(remote.projectBrief ?? "").trim();
  const country = String(remote.countrieISOcode ?? "").trim().toUpperCase();
  const studyType = String(remote.studyType ?? "").trim();

  if (brief && brief.toLowerCase() !== "test" && brief.length >= 4) {
    return brief.slice(0, 240);
  }
  const parts = [`GoWebSurveys #${id}`];
  if (country) parts.push(country);
  if (studyType) parts.push(studyType);
  if (brief) parts.push(brief);
  return parts.join(" · ");
}

function parseQuotaCells(
  quotaObj: GoWebSurveyQuotaInfo["Quota"]
): GoWebNormalizedQuotaGroup[] {
  if (!quotaObj || Array.isArray(quotaObj) || typeof quotaObj !== "object") {
    return [];
  }

  return Object.entries(quotaObj).map(([quotaId, cell]) => {
    const raw = (cell ?? {}) as GoWebQuotaCell;
    const remArr = Array.isArray(raw.remainingQuota) ? raw.remainingQuota : [raw.remainingQuota];
    const remainingQuota = Math.max(0, Number(remArr[0] ?? 0) || 0);
    const conditions = Array.isArray(raw.conditions)
      ? raw.conditions.map((c) => ({
          questionKey: String(c.profileQuestionKey ?? ""),
          answerKey: c.profileAnswerKey ? String(c.profileAnswerKey) : undefined,
          text:
            c.OptionText?.trim() ||
            (c.min !== undefined || c.max !== undefined
              ? `${c.min ?? ""}–${c.max ?? ""}`
              : String(c.profileAnswerKey ?? ""))
        }))
      : [];

    const summaryText =
      conditions.map((c) => c.text).filter(Boolean).join(" + ") || `Quota #${quotaId}`;

    return {
      quotaId,
      label: summaryText,
      remainingQuota,
      conditions
    };
  });
}

function mapSupportedDevices(rawCode?: string): Array<"desktop" | "mobile" | "tablet"> {
  const code = String(rawCode ?? "").trim();
  if (code === "2") return ["mobile"];
  if (code === "3") return ["tablet"];
  if (code === "4") return ["mobile", "tablet"];
  return ["desktop", "mobile", "tablet"];
}

export class GoWebSurveysSyncService {
  private cachedProviderId: Types.ObjectId | null = null;

  /**
   * Ensure GoWebSurveys exists in SurveyCompany collection
   */
  public async ensureGoWebSurveysCompany(): Promise<Types.ObjectId> {
    if (this.cachedProviderId) {
      return this.cachedProviderId;
    }
    const existingCompany = await SurveyCompany.findOne({ companyCode: "GOWEB" })
      .select("_id")
      .lean();
    if (existingCompany?._id) {
      this.cachedProviderId = existingCompany._id;
      return existingCompany._id;
    }
    const company = await SurveyCompany.findOneAndUpdate(
      { companyCode: "GOWEB" },
      {
        $setOnInsert: {
          companyCode: "GOWEB",
          companyName: "GoWebSurveys",
          providerType: "api_partner",
          status: "active",
          websiteUrl: "https://gowebsurveys.com",
          contactPersonName: "GoWebSurveys Supply Desk",
          companyEmail: "info@globalsurvey.gs",
          notes: "Automated integration via GoWebSurveys Supply API v2"
        }
      },
      { upsert: true, new: true }
    );
    this.cachedProviderId = company._id;
    return company._id;
  }

  public buildCallbackLinks(surveyId: number | string, callbackOrigin?: string) {
    const rawOrigin =
      callbackOrigin?.trim() ||
      env.CLIENT_URL ||
      "https://insightmatrix.online";
    const origin = rawOrigin.replace(/\/$/, "");
    const supplierPid = `GWS-${String(surveyId).trim()}`;

    return {
      SuccessLink: `${origin}/survey/callback/complete?pid=${encodeURIComponent(supplierPid)}&toid={{panellist_id}}`,
      disQualifiedLink: `${origin}/survey/callback/terminate?pid=${encodeURIComponent(supplierPid)}&toid={{panellist_id}}`,
      TermLink: `${origin}/survey/callback/terminate?pid=${encodeURIComponent(supplierPid)}&toid={{panellist_id}}`,
      OverQuotaLink: `${origin}/survey/callback/quota-full?pid=${encodeURIComponent(supplierPid)}&toid={{panellist_id}}`
    };
  }

  /**
   * Fetch all remote surveys from GoWebSurveys and augment with local import status.
   * Skips batch quotaStatus by default because GoWeb's quotaStatus endpoint takes ~8s+ per batch;
   * individual survey inspection & live quota polling fetch full quota cells on demand.
   */
  public async getRemoteSurveysWithLocalStatus(includeQuotas = false): Promise<{
    surveys: GoWebRemoteSurveyWithStatus[];
    countries: Array<{ code: string; name: string }>;
  }> {
    const [remoteSurveys, defs, providerId] = await Promise.all([
      goWebSurveysService.getActiveSurveys(),
      goWebSurveysService.getDefinitions().catch((): GoWebDefinitions => ({})),
      this.ensureGoWebSurveysCompany()
    ]);

    const surveyIds = remoteSurveys.map((s) => String(s.surveyID)).filter(Boolean);

    const [quotaInfos, existing] = await Promise.all([
      includeQuotas && surveyIds.length > 0
        ? goWebSurveysService.getQuotaStatus(surveyIds).catch(() => [])
        : Promise.resolve([]),
      PanelSurvey.find({
        $or: [{ providerId }, { surveyCode: /^GWS-/i }]
      })
        .select(
          "_id surveyName externalSurveyId surveyCode surveyStatus totalQuota remainingQuota externalSurveyUrl targetCountries targetLanguages incidenceRate estimatedLOI revenuePerComplete dynamicQuotaGroups notes"
        )
        .lean()
    ]);

    const quotaMap = new Map<string, GoWebSurveyQuotaInfo>();
    for (const q of quotaInfos) {
      quotaMap.set(String(q.surveyID), q);
    }

    type ExistingLocalGws = {
      id: string;
      surveyName: string;
      status: string;
      totalQuota: number;
      remainingQuota: number;
      externalSurveyUrl: string;
      targetCountries: string[];
      targetLanguages: string[];
      incidenceRate: number;
      estimatedLOI: number;
      revenuePerComplete: number;
      quotaCount: number;
      notes: string;
    };

    const existingMap = new Map<string, ExistingLocalGws>();
    for (const doc of existing) {
      const extId =
        String(doc.externalSurveyId ?? "").trim() ||
        String(doc.surveyCode ?? "")
          .replace(/^GWS-/i, "")
          .trim();
      if (!extId) continue;
      existingMap.set(extId, {
        id: String(doc._id),
        surveyName: String(doc.surveyName ?? `GoWebSurveys #${extId}`),
        status: String(doc.surveyStatus ?? "active"),
        totalQuota: Number(doc.totalQuota ?? 0) || 0,
        remainingQuota: Number(doc.remainingQuota ?? 0) || 0,
        externalSurveyUrl: String(doc.externalSurveyUrl ?? ""),
        targetCountries: Array.isArray(doc.targetCountries) ? doc.targetCountries : [],
        targetLanguages: Array.isArray(doc.targetLanguages) ? doc.targetLanguages : [],
        incidenceRate: Number(doc.incidenceRate ?? 0) || 0,
        estimatedLOI: Number(doc.estimatedLOI ?? 0) || 0,
        revenuePerComplete: Number(doc.revenuePerComplete ?? 0) || 0,
        quotaCount: Array.isArray(doc.dynamicQuotaGroups) ? doc.dynamicQuotaGroups.length : 0,
        notes: String(doc.notes ?? "")
      });
    }

    const countryNameMap = new Map<string, string>();
    for (const c of defs.countries ?? []) {
      if (c.countrieISOcode) {
        countryNameMap.set(c.countrieISOcode.toUpperCase(), c.countrieName);
      }
    }

    const countriesSet = new Map<string, string>();
    const seenSurveyIds = new Set<string>();
    const surveys: GoWebRemoteSurveyWithStatus[] = remoteSurveys.map((s) => {
      const idStr = String(s.surveyID ?? "").trim();
      if (idStr) seenSurveyIds.add(idStr);
      const surveyIDNum = Number(idStr) || 0;
      const quotaInfo = quotaMap.get(idStr);
      const parsedQuotas = parseQuotaCells(quotaInfo?.Quota);
      const quotaSum = parsedQuotas.reduce((acc, q) => acc + q.remainingQuota, 0);
      const targetCountNum = Number(s.surveyTargetCount) || 0;
      const statusCode = quotaInfo?.surveyStatus !== undefined ? String(quotaInfo.surveyStatus) : "2";
      const statusInfo = REMOTE_STATUS_MAP[statusCode] ?? { label: `Status ${statusCode}`, local: "active" };
      const match = existingMap.get(idStr);

      const iso = String(s.countrieISOcode ?? "").trim().toUpperCase();
      if (iso) {
        countriesSet.set(iso, countryNameMap.get(iso) ?? iso);
      }

      return {
        ...s,
        surveyID: idStr,
        surveyIDNum,
        surveyName: buildSurveyName(s),
        cpiNum: Number(s.surveyCPI) || 0,
        loiNum: Number(s.LOI) || 0,
        irNum: Number(s.IR) || 0,
        targetCountNum,
        remoteStatusCode: statusCode,
        remoteStatusLabel: statusInfo.label,
        liveRemainingQuota: quotaSum > 0 ? quotaSum : targetCountNum,
        quotaCount: parsedQuotas.length,
        isImported: Boolean(match),
        localSurveyId: match?.id,
        localStatus: match?.status,
        localRemainingQuota: match?.remainingQuota,
        localExternalSurveyUrl: match?.externalSurveyUrl
      };
    });

    // Keep all previously imported GoWebSurveys visible in the catalog list even if GoWeb's live feed rotates or omits them
    for (const [extId, local] of existingMap.entries()) {
      if (seenSurveyIds.has(extId)) continue;
      const iso = String(local.targetCountries[0] ?? "").trim().toUpperCase();
      if (iso) {
        countriesSet.set(iso, countryNameMap.get(iso) ?? iso);
      }
      const studyTypeMatch = local.notes.match(/^GoWebSurveys\s+\(([^)]+)\):/i);
      const briefText = local.notes.replace(/^GoWebSurveys\s+\([^)]*\):\s*/i, "");
      const statusLabel =
        local.status === "completed"
          ? "Closed"
          : local.status === "paused"
            ? "Paused"
            : local.status === "draft"
              ? "Draft"
              : "Running";

      surveys.push({
        surveyID: extId,
        surveyCPI: local.revenuePerComplete,
        surveyTargetCount: local.totalQuota,
        LOI: local.estimatedLOI,
        IR: local.incidenceRate,
        countrieISOcode: iso || "US",
        languageCountryCode: local.targetLanguages[0] ?? "",
        studyType: studyTypeMatch?.[1] || "Imported",
        projectBrief: briefText === "Imported from GoWebSurveys" ? "" : briefText,
        surveyIDNum: Number(extId) || 0,
        surveyName: local.surveyName,
        cpiNum: local.revenuePerComplete,
        loiNum: local.estimatedLOI,
        irNum: local.incidenceRate,
        targetCountNum: local.totalQuota,
        remoteStatusCode:
          local.status === "completed" ? "5" : local.status === "paused" ? "3" : "2",
        remoteStatusLabel: statusLabel,
        liveRemainingQuota: local.remainingQuota,
        quotaCount: local.quotaCount,
        isImported: true,
        localSurveyId: local.id,
        localStatus: local.status,
        localRemainingQuota: local.remainingQuota,
        localExternalSurveyUrl: local.externalSurveyUrl
      });
    }

    const countries = Array.from(countriesSet.entries())
      .map(([code, name]) => ({ code, name }))
      .sort((a, b) => a.name.localeCompare(b.name));

    return { surveys, countries };
  }

  /**
   * Fetch complete remote details (qualifications + live quota groups + local state) for one survey
   */
  public async getSurveyFullDetails(surveyId: number | string): Promise<GoWebSurveyFullDetails> {
    const idStr = String(surveyId).trim();
    const [{ surveys }, targeting, quotaInfos, profileQuestions] = await Promise.all([
      this.getRemoteSurveysWithLocalStatus(),
      goWebSurveysService.getSurveyQualification(idStr).catch((): GoWebSurveyTargeting => ({})),
      goWebSurveysService.getQuotaStatus([idStr]).catch((): GoWebSurveyQuotaInfo[] => []),
      goWebSurveysService.getProfileQuestions().catch(() => [])
    ]);

    const survey =
      surveys.find((s) => s.surveyID === idStr) ??
      ({
        surveyID: idStr,
        surveyIDNum: Number(idStr) || 0,
        surveyName: `GoWebSurveys #${idStr}`,
        surveyCPI: "0",
        surveyTargetCount: "0",
        LOI: "0",
        IR: "0",
        countrieISOcode: "",
        cpiNum: 0,
        loiNum: 0,
        irNum: 0,
        targetCountNum: 0,
        isImported: false
      } as GoWebRemoteSurveyWithStatus);

    const titleMap = new Map<string, string>();
    for (const q of profileQuestions) {
      titleMap.set(q.profileQuestionKey, q.profileQuestionTitle);
    }

    const qualifications: GoWebNormalizedQualification[] = Object.entries(targeting).map(
      ([questionKey, items]) => {
        const list = Array.isArray(items) ? items : [];
        const hasRange = list.some((it) => it.min !== undefined || it.max !== undefined);
        return {
          questionKey,
          questionTitle: titleMap.get(questionKey) || questionKey.replace(/_/g, " "),
          type: hasRange ? "range" : "options",
          options: hasRange
            ? list.map((it) => `${it.min ?? ""} – ${it.max ?? ""}`)
            : list.map((it) => it.OptionText || it.profileAnswerKey || String(it.optionID ?? "")),
          ranges: hasRange
            ? list.map((it) => ({ min: it.min ?? "", max: it.max ?? "" }))
            : undefined
        };
      }
    );

    const quotas = parseQuotaCells(quotaInfos[0]?.Quota);

    return {
      survey,
      qualifications,
      quotas,
      registeredEntryUrl: survey.localExternalSurveyUrl || null
    };
  }

  /**
   * Register entry link on GoWebSurveys for a specific survey
   */
  public async registerEntryLinkForSurvey(
    surveyId: number | string,
    callbackOrigin?: string,
    useStaticLink: 0 | 1 = 0
  ): Promise<GoWebRegisterResultItem> {
    const links = this.buildCallbackLinks(surveyId, callbackOrigin);
    let result: GoWebRegisterResultItem | null = null;
    try {
      result = await goWebSurveysService.registerEntryLink({
        surveyID: surveyId,
        ...links,
        useStaticLink
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new ApiError(502, `GoWebSurveys register failed for #${surveyId}: ${msg}`);
    }

    if (!result?.SurveyEntryUrl) {
      throw new ApiError(502, `GoWebSurveys did not return SurveyEntryUrl for survey #${surveyId}`);
    }

    return result;
  }

  /**
   * Import a single GoWebSurveys study into PanelSurvey
   */
  public async importSurveyById(
    surveyId: number | string,
    options: GoWebSyncOptions = {}
  ): Promise<{ survey: unknown; isNew: boolean; entryUrl: string }> {
    const idStr = String(surveyId).trim();
    const [providerId, activeSurveys, targeting, quotaInfos, registerItem] = await Promise.all([
      this.ensureGoWebSurveysCompany(),
      goWebSurveysService.getActiveSurveys().catch((): GoWebSurveySummary[] => []),
      options.syncQualifications !== false
        ? goWebSurveysService.getSurveyQualification(idStr).catch((): GoWebSurveyTargeting => ({}))
        : Promise.resolve({} as GoWebSurveyTargeting),
      goWebSurveysService.getQuotaStatus([idStr]).catch((): GoWebSurveyQuotaInfo[] => []),
      this.registerEntryLinkForSurvey(idStr, options.callbackOrigin, 0)
    ]);

    const quotaInfo = quotaInfos[0];
    const remote: GoWebSurveySummary | undefined =
      activeSurveys.find((s) => String(s.surveyID).trim() === idStr) ??
      (quotaInfo &&
      !["1", "3", "5"].includes(String(quotaInfo.surveyStatus ?? ""))
        ? {
            surveyID: idStr,
            surveyCPI: quotaInfo.surveyCPI ?? registerItem.surveyCPI ?? 0,
            surveyTargetCount: quotaInfo.surveyTargetCount ?? registerItem.surveyTargetCount ?? 100,
            LOI: 10,
            IR: 50,
            countrieISOcode: "US",
            projectBrief: quotaInfo.projectBrief ?? ""
          }
        : registerItem?.SurveyEntryUrl
          ? {
              surveyID: idStr,
              surveyCPI: registerItem.surveyCPI ?? 0,
              surveyTargetCount: registerItem.surveyTargetCount ?? 100,
              LOI: 10,
              IR: 50,
              countrieISOcode: "US",
              projectBrief: ""
            }
          : undefined);

    if (!remote) {
      throw new ApiError(400, `GoWebSurveys study #${idStr} was not found in active surveys`);
    }

    return this.upsertPanelSurvey(
      remote,
      providerId,
      registerItem,
      targeting,
      quotaInfo,
      options
    );
  }

  /**
   * Import only the explicitly selected GoWebSurveys IDs into PanelSurvey
   */
  public async syncSelectedSurveys(
    surveyIds: Array<string | number>,
    options: GoWebSyncOptions = {}
  ): Promise<GoWebSyncResult> {
    const selectedIds = Array.from(
      new Set(surveyIds.map((id) => String(id).trim()).filter(Boolean))
    );
    if (selectedIds.length === 0) {
      return { totalRemote: 0, created: 0, updated: 0, failed: 0, errors: [] };
    }

    const [providerId, allRemote, quotaInfos, registerResults] = await Promise.all([
      this.ensureGoWebSurveysCompany(),
      goWebSurveysService.getActiveSurveys().catch((): GoWebSurveySummary[] => []),
      goWebSurveysService.getQuotaStatus(selectedIds).catch((): GoWebSurveyQuotaInfo[] => []),
      goWebSurveysService
        .registerMultipleEntryLinks(
          selectedIds.map((id) => ({
            surveyID: id,
            ...this.buildCallbackLinks(id, options.callbackOrigin),
            useStaticLink: 0
          }))
        )
        .catch((): GoWebRegisterResultItem[] => [])
    ]);

    const remoteById = new Map(allRemote.map((s) => [String(s.surveyID).trim(), s]));
    const quotaById = new Map<string, GoWebSurveyQuotaInfo>();
    for (const q of quotaInfos) quotaById.set(String(q.surveyID ?? "").trim(), q);
    const regById = new Map<string, GoWebRegisterResultItem>();
    for (const r of registerResults) regById.set(String(r.surveyID ?? "").trim(), r);

    const remoteSurveys: GoWebSurveySummary[] = [];
    for (const id of selectedIds) {
      const existingRemote = remoteById.get(id);
      if (existingRemote) {
        remoteSurveys.push(existingRemote);
        continue;
      }
      const q = quotaById.get(id);
      const r = regById.get(id);
      if (q && !["1", "3", "5"].includes(String(q.surveyStatus ?? ""))) {
        remoteSurveys.push({
          surveyID: id,
          surveyCPI: q.surveyCPI ?? r?.surveyCPI ?? 0,
          surveyTargetCount: q.surveyTargetCount ?? r?.surveyTargetCount ?? 100,
          LOI: 10,
          IR: 50,
          countrieISOcode: "US",
          projectBrief: q.projectBrief ?? ""
        });
      } else if (r?.SurveyEntryUrl || !q) {
        // Still attempt individual register/import if quotaStatus didn't respond
        remoteSurveys.push({
          surveyID: id,
          surveyCPI: r?.surveyCPI ?? 0,
          surveyTargetCount: r?.surveyTargetCount ?? 100,
          LOI: 10,
          IR: 50,
          countrieISOcode: "US",
          projectBrief: ""
        });
      }
    }

    return this.syncRemoteSubset(remoteSurveys, providerId, options, quotaById, regById);
  }

  /**
   * Sync all active GoWebSurveys studies into PanelSurvey
   */
  public async syncAllSurveys(options: GoWebSyncOptions = {}): Promise<GoWebSyncResult> {
    const providerId = await this.ensureGoWebSurveysCompany();
    const remoteSurveys = await goWebSurveysService.getActiveSurveys();
    return this.syncRemoteSubset(remoteSurveys, providerId, options);
  }

  /**
   * Remove an imported GoWebSurveys study and its vendor allocations from local IMX catalog
   */
  public async removeImportedSurvey(
    surveyId: number | string
  ): Promise<{ removed: boolean; deletedAllocations: number }> {
    const idStr = String(surveyId).trim();
    const providerId = await this.ensureGoWebSurveysCompany();
    const doc = await PanelSurvey.findOne({
      $or: [
        { providerId, externalSurveyId: idStr },
        { surveyCode: `GWS-${idStr}`.toUpperCase() }
      ]
    })
      .select("_id")
      .lean();

    if (!doc) {
      return { removed: false, deletedAllocations: 0 };
    }

    const [allocRes] = await Promise.all([
      VendorSurveyAllocation.deleteMany({ panelSurveyId: doc._id }),
      PanelSurvey.deleteOne({ _id: doc._id })
    ]);

    return {
      removed: true,
      deletedAllocations: allocRes.deletedCount ?? 0
    };
  }

  private async syncRemoteSubset(
    remoteSurveys: GoWebSurveySummary[],
    providerId: Types.ObjectId,
    options: GoWebSyncOptions = {},
    preFetchedQuotaMap?: Map<string, GoWebSurveyQuotaInfo>,
    preFetchedRegMap?: Map<string, GoWebRegisterResultItem>
  ): Promise<GoWebSyncResult> {
    const surveyIds = remoteSurveys.map((s) => String(s.surveyID)).filter(Boolean);

    const [quotaInfos, registerResults] = await Promise.all([
      preFetchedQuotaMap || surveyIds.length === 0
        ? Promise.resolve([])
        : goWebSurveysService.getQuotaStatus(surveyIds).catch(() => []),
      preFetchedRegMap || surveyIds.length === 0
        ? Promise.resolve([])
        : goWebSurveysService
            .registerMultipleEntryLinks(
              surveyIds.map((id) => ({
                surveyID: id,
                ...this.buildCallbackLinks(id, options.callbackOrigin),
                useStaticLink: 0
              }))
            )
            .catch(() => [])
    ]);

    const quotaMap = preFetchedQuotaMap ?? new Map<string, GoWebSurveyQuotaInfo>();
    if (!preFetchedQuotaMap) {
      for (const q of quotaInfos) quotaMap.set(String(q.surveyID), q);
    }

    const regMap = preFetchedRegMap ?? new Map<string, GoWebRegisterResultItem>();
    if (!preFetchedRegMap) {
      for (const r of registerResults) regMap.set(String(r.surveyID), r);
    }

    let created = 0;
    let updated = 0;
    let failed = 0;
    const errors: string[] = [];
    const importedSurveyIds: Record<string, string> = {};

    const SYNC_CONCURRENCY = 8;
    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(SYNC_CONCURRENCY, Math.max(1, remoteSurveys.length)) },
      async () => {
        while (cursor < remoteSurveys.length) {
          const idx = cursor++;
          const remote = remoteSurveys[idx];
          const idStr = String(remote.surveyID).trim();
          try {
            let regItem = regMap.get(idStr) ?? null;
            if (!regItem?.SurveyEntryUrl) {
              regItem = await this.registerEntryLinkForSurvey(idStr, options.callbackOrigin, 0);
            }

            let targeting: GoWebSurveyTargeting = {};
            if (options.syncQualifications !== false) {
              targeting = await Promise.race([
                goWebSurveysService
                  .getSurveyQualification(idStr)
                  .catch((): GoWebSurveyTargeting => ({})),
                new Promise<GoWebSurveyTargeting>((resolve) => setTimeout(() => resolve({}), 5_000))
              ]);
            }

            const res = await this.upsertPanelSurvey(
              remote,
              providerId,
              regItem,
              targeting,
              quotaMap.get(idStr),
              options
            );
            const savedId = (res.survey as { _id?: unknown; id?: string } | null)?._id;
            if (savedId) {
              importedSurveyIds[idStr] = String(savedId);
            }
            if (res.isNew) created += 1;
            else updated += 1;
          } catch (err: unknown) {
            failed += 1;
            const msg = err instanceof Error ? err.message : String(err);
            errors.push(`Survey ${idStr}: ${msg}`);
            logger.error(`GoWebSurveys sync error for survey ${idStr}: ${msg}`);
          }
        }
      }
    );
    await Promise.all(workers);

    return {
      totalRemote: remoteSurveys.length,
      created,
      updated,
      failed,
      errors,
      importedSurveyIds
    };
  }

  private async upsertPanelSurvey(
    remote: GoWebSurveySummary,
    providerId: Types.ObjectId,
    registerItem: GoWebRegisterResultItem,
    targeting: GoWebSurveyTargeting,
    quotaInfo: GoWebSurveyQuotaInfo | undefined,
    options: GoWebSyncOptions
  ): Promise<{ survey: unknown; isNew: boolean; entryUrl: string }> {
    const idStr = String(remote.surveyID).trim();
    const surveyCode = `GWS-${idStr}`.toUpperCase();
    const supplierProjectPid = surveyCode;
    const targetAudience = options.surveyAudience || "internal";

    const existing = await PanelSurvey.findOne({
      $or: [{ externalSurveyId: idStr, providerId }, { surveyCode }]
    });

    const entryUrl = sanitizeEntryUrl(registerItem.SurveyEntryUrl).slice(0, 4000);
    if (!entryUrl) {
      throw new ApiError(502, `GoWebSurveys returned an empty entry URL for survey #${idStr}`);
    }
    const cpi = Math.max(0, Number(remote.surveyCPI ?? registerItem.surveyCPI) || 0);
    const loi = Math.max(0, Number(remote.LOI) || 1);
    const ir = Math.min(100, Math.max(0, Number(remote.IR) || 50));
    const parsedQuotas = parseQuotaCells(quotaInfo?.Quota);
    const quotaSum = parsedQuotas.reduce((acc, q) => acc + q.remainingQuota, 0);
    const targetQuota = Math.max(
      0,
      Math.round(
        Number(remote.surveyTargetCount) ||
          Number(registerItem.surveyTargetCount) ||
          quotaSum ||
          100
      )
    );
    const remainingQuota = Math.max(0, Math.round(quotaSum > 0 ? quotaSum : targetQuota));

    const remoteStatusCode =
      quotaInfo?.surveyStatus !== undefined ? String(quotaInfo.surveyStatus) : "2";
    const remoteMappedStatus = REMOTE_STATUS_MAP[remoteStatusCode]?.local ?? "active";
    const targetStatus =
      options.defaultStatus || (options.autoActivate ? "active" : remoteMappedStatus);

    const country = String(remote.countrieISOcode ?? "").trim().toUpperCase();
    const targetCountries = country ? [country] : [];

    const lang = String(remote.languageCountryCode || remote.languageCode || "").trim();
    const targetLanguages = lang ? [lang] : [];

    // Parse gender, age, industries, and professions from GoWebSurveys targeting
    let targetGender: "all" | "male" | "female" = "all";
    if (Array.isArray(targeting.gender) && targeting.gender.length > 0) {
      const texts = targeting.gender.map((g) => String(g.OptionText ?? "").toLowerCase());
      const hasMale = texts.some((t) => t === "male" || t.includes("man"));
      const hasFemale = texts.some((t) => t === "female" || t.includes("woman"));
      if (hasMale && !hasFemale) targetGender = "male";
      else if (hasFemale && !hasMale) targetGender = "female";
    }

    let targetAgeMin: number | null = null;
    let targetAgeMax: number | null = null;
    if (Array.isArray(targeting.age) && targeting.age.length > 0) {
      const mins = targeting.age
        .map((a) => Number(a.min))
        .filter((n) => Number.isFinite(n) && n > 0);
      const maxes = targeting.age
        .map((a) => Number(a.max))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (mins.length > 0) targetAgeMin = Math.min(...mins);
      if (maxes.length > 0) targetAgeMax = Math.max(...maxes);
    }

    const targetIndustries = Array.isArray(targeting.b2b_industry)
      ? targeting.b2b_industry
          .map((i) => String(i.OptionText ?? "").trim())
          .filter(Boolean)
          .slice(0, 50)
      : [];

    const targetProfessions = Array.isArray(targeting.employment_status)
      ? targeting.employment_status
          .map((p) => String(p.OptionText ?? "").trim())
          .filter(Boolean)
          .slice(0, 50)
      : [];

    const dynamicQuotaGroups = parsedQuotas.map((q) => ({
      groupName: `Quota #${q.quotaId}: ${q.label}`.slice(0, 200),
      groupDescription: q.conditions
        .map((c) => `${c.questionKey}: ${c.text}`)
        .join(" | ")
        .slice(0, 2000),
      totalQuota: q.remainingQuota,
      remainingQuota: q.remainingQuota,
      status: q.remainingQuota > 0 ? "active" : "filled"
    }));

    const surveyName = buildSurveyName(remote).slice(0, 300);
    const brief = String(remote.projectBrief ?? "").trim();

    const updateDoc: Record<string, unknown> = {
      surveyName,
      publicSurveyName: generatePublicSurveyName(surveyCode, idStr),
      surveyCode,
      externalSurveyId: idStr,
      providerId,
      surveyAudience: targetAudience,
      externalSurveyUrl: entryUrl,
      supplierProjectPid,
      trackingParameterName: "pid",
      participantQueryParam: "toid",
      incidenceRate: ir,
      estimatedLOI: loi,
      revenuePerComplete: cpi,
      companyBillingAmount: cpi,
      totalQuota: targetQuota,
      remainingQuota,
      dynamicQuotaGroups,
      targetCountries,
      targetLanguages,
      targetGender,
      targetDevices: mapSupportedDevices(remote.projectSupportedDevice),
      targetIndustries,
      targetProfessions,
      notes: (brief
        ? `GoWebSurveys (${remote.studyType || "API"}): ${brief}`
        : "Imported from GoWebSurveys"
      ).slice(0, 16000)
    };

    if (targetAgeMin !== null) updateDoc.targetAgeMin = targetAgeMin;
    if (targetAgeMax !== null) updateDoc.targetAgeMax = targetAgeMax;

    if (!existing) {
      updateDoc.surveyStatus = targetStatus;
      try {
        const createdDoc = await PanelSurvey.create(updateDoc);
        return { survey: createdDoc, isNew: true, entryUrl };
      } catch (err: unknown) {
        const code = (err as { code?: number })?.code;
        if (code === 11000) {
          const updatedDoc = await PanelSurvey.findOneAndUpdate(
            { surveyCode },
            { $set: updateDoc },
            { new: true }
          );
          return { survey: updatedDoc, isNew: false, entryUrl };
        }
        throw err;
      }
    }

    if (options.autoActivate || options.defaultStatus || targetStatus === "active") {
      updateDoc.surveyStatus = targetStatus;
    }

    const updatedDoc = await PanelSurvey.findByIdAndUpdate(
      existing._id,
      { $set: updateDoc },
      { new: true }
    );
    return { survey: updatedDoc, isNew: false, entryUrl };
  }

  /**
   * Poll live quota & status for one GoWebSurveys study and sync into PanelSurvey if imported
   */
  public async syncSurveyQuotas(surveyId: number | string): Promise<{
    quotaInfo: GoWebSurveyQuotaInfo | null;
    quotas: GoWebNormalizedQuotaGroup[];
    updated: boolean;
  }> {
    const idStr = String(surveyId).trim();
    const infos = await goWebSurveysService.getQuotaStatus([idStr]);
    const quotaInfo = infos[0] ?? null;
    if (!quotaInfo) {
      return { quotaInfo: null, quotas: [], updated: false };
    }

    const quotas = parseQuotaCells(quotaInfo.Quota);
    const remainingSum = quotas.reduce((acc, q) => acc + q.remainingQuota, 0);
    const statusCode = String(quotaInfo.surveyStatus ?? "2");
    const mappedStatus = REMOTE_STATUS_MAP[statusCode]?.local ?? "active";

    const providerId = await this.ensureGoWebSurveysCompany();
    const survey = await PanelSurvey.findOne({
      providerId,
      externalSurveyId: idStr
    });

    if (survey) {
      if (remainingSum > 0) {
        survey.remainingQuota = remainingSum;
      }
      if (quotas.length > 0) {
        survey.set(
          "dynamicQuotaGroups",
          quotas.map((q) => ({
            groupName: `Quota #${q.quotaId}: ${q.label}`.slice(0, 200),
            groupDescription: q.conditions
              .map((c) => `${c.questionKey}: ${c.text}`)
              .join(" | "),
            totalQuota: q.remainingQuota,
            remainingQuota: q.remainingQuota,
            status: q.remainingQuota > 0 ? "active" : "filled"
          }))
        );
      }
      survey.surveyStatus = mappedStatus;
      await survey.save();
      return { quotaInfo, quotas, updated: true };
    }

    return { quotaInfo, quotas, updated: false };
  }
}

export const goWebSurveysSyncService = new GoWebSurveysSyncService();
