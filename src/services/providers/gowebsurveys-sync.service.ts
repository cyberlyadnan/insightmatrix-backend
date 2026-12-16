import { Types } from "mongoose";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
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
  /**
   * Ensure GoWebSurveys exists in SurveyCompany collection
   */
  public async ensureGoWebSurveysCompany(): Promise<Types.ObjectId> {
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
      surveyIds.length > 0
        ? PanelSurvey.find({
            providerId,
            externalSurveyId: { $in: surveyIds }
          })
            .select("_id externalSurveyId surveyStatus remainingQuota externalSurveyUrl")
            .lean()
        : Promise.resolve([])
    ]);

    const quotaMap = new Map<string, GoWebSurveyQuotaInfo>();
    for (const q of quotaInfos) {
      quotaMap.set(String(q.surveyID), q);
    }

    const existingMap = new Map<
      string,
      { id: string; status: string; remainingQuota: number; externalSurveyUrl: string }
    >();
    for (const doc of existing) {
      if (doc.externalSurveyId) {
        existingMap.set(doc.externalSurveyId, {
          id: String(doc._id),
          status: doc.surveyStatus,
          remainingQuota: Number(doc.remainingQuota ?? 0),
          externalSurveyUrl: String(doc.externalSurveyUrl ?? "")
        });
      }
    }

    const countryNameMap = new Map<string, string>();
    for (const c of defs.countries ?? []) {
      if (c.countrieISOcode) {
        countryNameMap.set(c.countrieISOcode.toUpperCase(), c.countrieName);
      }
    }

    const countriesSet = new Map<string, string>();
    const surveys: GoWebRemoteSurveyWithStatus[] = remoteSurveys.map((s) => {
      const idStr = String(s.surveyID ?? "").trim();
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
    const result = await goWebSurveysService.registerEntryLink({
      surveyID: surveyId,
      ...links,
      useStaticLink
    });

    if (!result?.SurveyEntryUrl) {
      throw new Error(`GoWebSurveys did not return SurveyEntryUrl for survey #${surveyId}`);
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
      goWebSurveysService.getActiveSurveys(),
      options.syncQualifications !== false
        ? goWebSurveysService.getSurveyQualification(idStr).catch((): GoWebSurveyTargeting => ({}))
        : Promise.resolve({} as GoWebSurveyTargeting),
      goWebSurveysService.getQuotaStatus([idStr]).catch((): GoWebSurveyQuotaInfo[] => []),
      this.registerEntryLinkForSurvey(idStr, options.callbackOrigin, 0)
    ]);

    const quotaInfo = quotaInfos[0];
    const remote: GoWebSurveySummary | undefined =
      activeSurveys.find((s) => String(s.surveyID).trim() === idStr) ??
      (quotaInfo && (String(quotaInfo.surveyStatus) === "2" || String(quotaInfo.surveyStatus) === "20")
        ? {
            surveyID: idStr,
            surveyCPI: quotaInfo.surveyCPI ?? 0,
            surveyTargetCount: quotaInfo.surveyTargetCount ?? 100,
            LOI: 10,
            IR: 50,
            countrieISOcode: "US",
            projectBrief: quotaInfo.projectBrief ?? ""
          }
        : undefined);
    if (!remote) {
      throw new Error(`GoWebSurveys study #${idStr} was not found in active surveys`);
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
    const selectedSet = new Set(surveyIds.map((id) => String(id).trim()).filter(Boolean));
    if (selectedSet.size === 0) {
      return { totalRemote: 0, created: 0, updated: 0, failed: 0, errors: [] };
    }

    const providerId = await this.ensureGoWebSurveysCompany();
    const allRemote = await goWebSurveysService.getActiveSurveys();
    const remoteById = new Map(allRemote.map((s) => [String(s.surveyID).trim(), s]));
    const missingIds = Array.from(selectedSet).filter((id) => !remoteById.has(id));
    if (missingIds.length > 0) {
      const fallbackQuotas = await goWebSurveysService.getQuotaStatus(missingIds).catch(() => []);
      for (const q of fallbackQuotas) {
        const sid = String(q.surveyID ?? "").trim();
        const st = String(q.surveyStatus ?? "");
        if (sid && (st === "2" || st === "20" || st === "")) {
          remoteById.set(sid, {
            surveyID: sid,
            surveyCPI: q.surveyCPI ?? 0,
            surveyTargetCount: q.surveyTargetCount ?? 100,
            LOI: 10,
            IR: 50,
            countrieISOcode: "US",
            projectBrief: q.projectBrief ?? ""
          });
        }
      }
    }
    const remoteSurveys = Array.from(selectedSet)
      .map((id) => remoteById.get(id))
      .filter((s): s is GoWebSurveySummary => Boolean(s));
    return this.syncRemoteSubset(remoteSurveys, providerId, options);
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
    options: GoWebSyncOptions = {}
  ): Promise<GoWebSyncResult> {
    const surveyIds = remoteSurveys.map((s) => String(s.surveyID)).filter(Boolean);

    const [quotaInfos, registerResults] = await Promise.all([
      surveyIds.length > 0
        ? goWebSurveysService.getQuotaStatus(surveyIds).catch(() => [])
        : Promise.resolve([]),
      surveyIds.length > 0
        ? goWebSurveysService
            .registerMultipleEntryLinks(
              surveyIds.map((id) => ({
                surveyID: id,
                ...this.buildCallbackLinks(id, options.callbackOrigin),
                useStaticLink: 0
              }))
            )
            .catch(() => [])
        : Promise.resolve([])
    ]);

    const quotaMap = new Map<string, GoWebSurveyQuotaInfo>();
    for (const q of quotaInfos) quotaMap.set(String(q.surveyID), q);

    const regMap = new Map<string, GoWebRegisterResultItem>();
    for (const r of registerResults) regMap.set(String(r.surveyID), r);

    let created = 0;
    let updated = 0;
    let failed = 0;
    const errors: string[] = [];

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
              targeting = await goWebSurveysService
                .getSurveyQualification(idStr)
                .catch((): GoWebSurveyTargeting => ({}));
            }

            const res = await this.upsertPanelSurvey(
              remote,
              providerId,
              regItem,
              targeting,
              quotaMap.get(idStr),
              options
            );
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
      errors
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

    const entryUrl = sanitizeEntryUrl(registerItem.SurveyEntryUrl);
    const cpi = Number(remote.surveyCPI ?? registerItem.surveyCPI) || 0;
    const loi = Number(remote.LOI) || 1;
    const ir = Math.min(100, Math.max(0, Number(remote.IR) || 50));
    const parsedQuotas = parseQuotaCells(quotaInfo?.Quota);
    const quotaSum = parsedQuotas.reduce((acc, q) => acc + q.remainingQuota, 0);
    const targetQuota =
      Number(remote.surveyTargetCount) ||
      Number(registerItem.surveyTargetCount) ||
      quotaSum ||
      100;
    const remainingQuota = quotaSum > 0 ? quotaSum : targetQuota;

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
      groupDescription: q.conditions.map((c) => `${c.questionKey}: ${c.text}`).join(" | "),
      totalQuota: q.remainingQuota,
      remainingQuota: q.remainingQuota,
      status: q.remainingQuota > 0 ? "active" : "filled"
    }));

    const surveyName = buildSurveyName(remote);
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
      notes: brief ? `GoWebSurveys (${remote.studyType || "API"}): ${brief}` : "Imported from GoWebSurveys"
    };

    if (targetAgeMin !== null) updateDoc.targetAgeMin = targetAgeMin;
    if (targetAgeMax !== null) updateDoc.targetAgeMax = targetAgeMax;

    if (!existing) {
      updateDoc.surveyStatus = targetStatus;
      const createdDoc = await PanelSurvey.create(updateDoc);
      return { survey: createdDoc, isNew: true, entryUrl };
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
