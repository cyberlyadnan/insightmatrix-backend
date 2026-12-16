import { Types } from "mongoose";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { PanelSurvey } from "../../models/PanelSurvey";
import { SurveyCompany } from "../../models/SurveyCompany";
import { VendorSurveyAllocation } from "../../models/VendorSurveyAllocation";
import type { GoWebQuotaCell, GoWebSurveyQuotaInfo, GoWebSurveySummary } from "../../types/gowebsurveys.types";
import type { SurveySherpaSurveySummary } from "../../types/surveysherpa.types";
import { goWebSurveysService } from "./gowebsurveys.service";
import { surveySherpaService } from "./surveysherpa.service";

export type ProviderStatusSyncSummary = {
  provider: "goweb" | "surveysherpa";
  checkedActiveCount: number;
  remoteActiveCount: number;
  pausedCount: number;
  completedCount: number;
  allocationsUpdated: number;
  skipped: boolean;
  skipReason?: string;
  error?: string;
  durationMs: number;
};

export type FullProviderStatusSyncReport = {
  lastRunAt: string;
  trigger: "scheduler" | "manual" | "catalog";
  goweb: ProviderStatusSyncSummary;
  surveysherpa: ProviderStatusSyncSummary;
};

type ActiveSurveyLean = {
  _id: Types.ObjectId;
  externalSurveyId?: string;
  surveyCode?: string;
  remainingQuota?: number;
  totalQuota?: number;
};

async function findActiveImportedSurveys(
  companyCode: "GOWEB" | "SURVEYSHERPA",
  codePrefix: "GWS-" | "SS-"
): Promise<ActiveSurveyLean[]> {
  const company = await SurveyCompany.findOne({ companyCode }).select("_id").lean();
  const codeRegex = new RegExp(`^${codePrefix}`, "i");
  const filter = company?._id
    ? {
        surveyStatus: "active",
        $or: [{ providerId: company._id }, { surveyCode: codeRegex }]
      }
    : {
        surveyStatus: "active",
        surveyCode: codeRegex
      };

  return PanelSurvey.find(filter)
    .select("_id externalSurveyId surveyCode remainingQuota totalQuota")
    .lean<ActiveSurveyLean[]>();
}

function extractExternalId(doc: ActiveSurveyLean, codePrefix: "GWS-" | "SS-"): string {
  const direct = String(doc.externalSurveyId ?? "").trim();
  if (direct) return direct;
  const code = String(doc.surveyCode ?? "").trim();
  const prefixRegex = new RegExp(`^${codePrefix}`, "i");
  return code.replace(prefixRegex, "").trim();
}

async function deactivateStaleSurveys(
  pausedIds: Types.ObjectId[],
  completedIds: Types.ObjectId[]
): Promise<{ pausedCount: number; completedCount: number; allocationsUpdated: number }> {
  let pausedCount = 0;
  let completedCount = 0;
  let allocationsUpdated = 0;

  if (pausedIds.length > 0) {
    const [surveyRes, allocRes] = await Promise.all([
      PanelSurvey.updateMany(
        { _id: { $in: pausedIds }, surveyStatus: "active" },
        { $set: { surveyStatus: "paused" } }
      ),
      VendorSurveyAllocation.updateMany(
        { panelSurveyId: { $in: pausedIds }, status: "active" },
        { $set: { status: "paused" } }
      )
    ]);
    pausedCount = surveyRes.modifiedCount ?? 0;
    allocationsUpdated += allocRes.modifiedCount ?? 0;
  }

  if (completedIds.length > 0) {
    const [surveyRes, allocRes] = await Promise.all([
      PanelSurvey.updateMany(
        { _id: { $in: completedIds }, surveyStatus: "active" },
        { $set: { surveyStatus: "completed", remainingQuota: 0 } }
      ),
      VendorSurveyAllocation.updateMany(
        { panelSurveyId: { $in: completedIds }, status: "active" },
        { $set: { status: "completed", liveRemainingQuota: 0 } }
      )
    ]);
    completedCount = surveyRes.modifiedCount ?? 0;
    allocationsUpdated += allocRes.modifiedCount ?? 0;
  }

  return { pausedCount, completedCount, allocationsUpdated };
}

function sumGoWebRemainingQuota(quotaObj: GoWebSurveyQuotaInfo["Quota"]): {
  cellCount: number;
  remainingSum: number;
} {
  if (!quotaObj || Array.isArray(quotaObj) || typeof quotaObj !== "object") {
    return { cellCount: 0, remainingSum: 0 };
  }
  const entries = Object.values(quotaObj);
  let remainingSum = 0;
  for (const rawCell of entries) {
    const cell = (rawCell ?? {}) as GoWebQuotaCell;
    const remArr = Array.isArray(cell.remainingQuota)
      ? cell.remainingQuota
      : [cell.remainingQuota];
    remainingSum += Math.max(0, Number(remArr[0] ?? 0) || 0);
  }
  return { cellCount: entries.length, remainingSum };
}

function classifySherpaRemoteState(remote: SurveySherpaSurveySummary): "active" | "paused" | "completed" {
  const completeRequired = Number(remote.complete_required);
  if (Number.isFinite(completeRequired) && completeRequired <= 0) {
    return "completed";
  }

  const raw = remote as unknown as Record<string, unknown>;
  if (raw.is_active === false || raw.active === false) {
    return "paused";
  }

  const statusVal = String(raw.status ?? raw.survey_status ?? raw.surveyStatus ?? "").trim();
  if (statusVal) {
    if (/^(closed|completed|complete|ended|filled)$/i.test(statusVal)) {
      return "completed";
    }
    if (/^(paused|inactive|hold|on_hold|stopped|disabled|draft|0|false)$/i.test(statusVal)) {
      return "paused";
    }
  }

  return "active";
}

class ProviderStatusSyncService {
  private timer: NodeJS.Timeout | null = null;
  private bootTimer: NodeJS.Timeout | null = null;
  private inFlightSync: Promise<FullProviderStatusSyncReport> | null = null;
  private lastReport: FullProviderStatusSyncReport | null = null;

  public getLastReport(): FullProviderStatusSyncReport | null {
    return this.lastReport;
  }

  /**
   * Synchronize status ONLY for locally active GoWebSurveys studies.
   * Never scans inactive/historical surveys in MongoDB and never deactivates on API failure.
   */
  public async syncActiveGoWebSurveys(
    preFetchedRemoteSurveys?: GoWebSurveySummary[]
  ): Promise<ProviderStatusSyncSummary> {
    const started = Date.now();
    try {
      const activeLocal = await findActiveImportedSurveys("GOWEB", "GWS-");
      if (activeLocal.length === 0) {
        return {
          provider: "goweb",
          checkedActiveCount: 0,
          remoteActiveCount: preFetchedRemoteSurveys?.length ?? 0,
          pausedCount: 0,
          completedCount: 0,
          allocationsUpdated: 0,
          skipped: true,
          skipReason: "No locally active GoWebSurveys studies",
          durationMs: Date.now() - started
        };
      }

      if (
        !preFetchedRemoteSurveys &&
        (!goWebSurveysService.getApiKey() || !goWebSurveysService.getPayloadId())
      ) {
        return {
          provider: "goweb",
          checkedActiveCount: activeLocal.length,
          remoteActiveCount: 0,
          pausedCount: 0,
          completedCount: 0,
          allocationsUpdated: 0,
          skipped: true,
          skipReason: "GoWebSurveys API credentials not configured",
          durationMs: Date.now() - started
        };
      }

      const remoteSurveys =
        preFetchedRemoteSurveys ?? (await goWebSurveysService.getActiveSurveys());

      const liveActiveIds = new Set(
        remoteSurveys.map((s) => String(s.surveyID ?? "").trim()).filter(Boolean)
      );

      const activeExternalIds = Array.from(
        new Set(
          activeLocal
            .map((doc) => extractExternalId(doc, "GWS-"))
            .filter(Boolean)
        )
      );

      // Query targeted quota/status ONLY for our active imported survey IDs
      const quotaInfos =
        activeExternalIds.length > 0
          ? await goWebSurveysService.getQuotaStatus(activeExternalIds).catch(() => [])
          : [];
      const quotaBySurveyId = new Map<string, GoWebSurveyQuotaInfo>();
      for (const info of quotaInfos) {
        const sid = String(info.surveyID ?? "").trim();
        if (sid) quotaBySurveyId.set(sid, info);
      }

      const pausedIds: Types.ObjectId[] = [];
      const completedIds: Types.ObjectId[] = [];
      const quotaUpdates: Array<{
        updateOne: {
          filter: { _id: Types.ObjectId };
          update: { $set: { remainingQuota: number } };
        };
      }> = [];

      for (const doc of activeLocal) {
        const extId = extractExternalId(doc, "GWS-");
        if (!extId) continue;

        const quotaInfo = quotaBySurveyId.get(extId);
        const quotaSummary = sumGoWebRemainingQuota(quotaInfo?.Quota);
        const statusCode = quotaInfo?.surveyStatus !== undefined ? String(quotaInfo.surveyStatus) : "";

        if (!liveActiveIds.has(extId)) {
          if (
            statusCode === "5" ||
            (quotaInfo !== undefined && quotaSummary.cellCount > 0 && quotaSummary.remainingSum === 0)
          ) {
            completedIds.push(doc._id);
          } else {
            pausedIds.push(doc._id);
          }
          continue;
        }

        if (statusCode === "5") {
          completedIds.push(doc._id);
          continue;
        }
        if (statusCode === "3" || statusCode === "1") {
          pausedIds.push(doc._id);
          continue;
        }
        if (quotaSummary.cellCount > 0 && quotaSummary.remainingSum === 0) {
          completedIds.push(doc._id);
          continue;
        }

        if (
          quotaSummary.cellCount > 0 &&
          quotaSummary.remainingSum > 0 &&
          quotaSummary.remainingSum !== Number(doc.remainingQuota ?? 0)
        ) {
          quotaUpdates.push({
            updateOne: {
              filter: { _id: doc._id },
              update: { $set: { remainingQuota: quotaSummary.remainingSum } }
            }
          });
        }
      }

      const [{ pausedCount, completedCount, allocationsUpdated }] = await Promise.all([
        deactivateStaleSurveys(pausedIds, completedIds),
        quotaUpdates.length > 0 ? PanelSurvey.bulkWrite(quotaUpdates) : Promise.resolve(null)
      ]);

      return {
        provider: "goweb",
        checkedActiveCount: activeLocal.length,
        remoteActiveCount: remoteSurveys.length,
        pausedCount,
        completedCount,
        allocationsUpdated,
        skipped: false,
        durationMs: Date.now() - started
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn(`GoWebSurveys active-status sync failed safely: ${msg}`);
      return {
        provider: "goweb",
        checkedActiveCount: 0,
        remoteActiveCount: 0,
        pausedCount: 0,
        completedCount: 0,
        allocationsUpdated: 0,
        skipped: false,
        error: msg,
        durationMs: Date.now() - started
      };
    }
  }

  /**
   * Synchronize status ONLY for locally active SurveySherpa studies.
   * Never scans inactive/historical surveys in MongoDB and never deactivates on API failure.
   */
  public async syncActiveSherpaSurveys(
    preFetchedRemoteSurveys?: SurveySherpaSurveySummary[]
  ): Promise<ProviderStatusSyncSummary> {
    const started = Date.now();
    try {
      const activeLocal = await findActiveImportedSurveys("SURVEYSHERPA", "SS-");
      if (activeLocal.length === 0) {
        return {
          provider: "surveysherpa",
          checkedActiveCount: 0,
          remoteActiveCount: preFetchedRemoteSurveys?.length ?? 0,
          pausedCount: 0,
          completedCount: 0,
          allocationsUpdated: 0,
          skipped: true,
          skipReason: "No locally active SurveySherpa studies",
          durationMs: Date.now() - started
        };
      }

      if (!preFetchedRemoteSurveys && !surveySherpaService.getAccessKey()) {
        return {
          provider: "surveysherpa",
          checkedActiveCount: activeLocal.length,
          remoteActiveCount: 0,
          pausedCount: 0,
          completedCount: 0,
          allocationsUpdated: 0,
          skipped: true,
          skipReason: "SurveySherpa access key not configured",
          durationMs: Date.now() - started
        };
      }

      const remoteSurveys =
        preFetchedRemoteSurveys ?? (await surveySherpaService.getAllSurveys());

      const remoteMap = new Map<string, SurveySherpaSurveySummary>();
      for (const s of remoteSurveys) {
        const raw = s as unknown as Record<string, unknown>;
        const sid = String(s?.survey_id ?? raw?.id ?? "").trim();
        if (sid) remoteMap.set(sid, s);
      }

      const pausedIds: Types.ObjectId[] = [];
      const completedIds: Types.ObjectId[] = [];

      for (const doc of activeLocal) {
        const extId = extractExternalId(doc, "SS-");
        if (!extId) continue;

        const remote = remoteMap.get(extId);
        if (!remote) {
          pausedIds.push(doc._id);
          continue;
        }

        const remoteState = classifySherpaRemoteState(remote);
        if (remoteState === "completed") {
          completedIds.push(doc._id);
        } else if (remoteState === "paused") {
          pausedIds.push(doc._id);
        }
      }

      const { pausedCount, completedCount, allocationsUpdated } = await deactivateStaleSurveys(
        pausedIds,
        completedIds
      );

      return {
        provider: "surveysherpa",
        checkedActiveCount: activeLocal.length,
        remoteActiveCount: remoteSurveys.length,
        pausedCount,
        completedCount,
        allocationsUpdated,
        skipped: false,
        durationMs: Date.now() - started
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn(`SurveySherpa active-status sync failed safely: ${msg}`);
      return {
        provider: "surveysherpa",
        checkedActiveCount: 0,
        remoteActiveCount: 0,
        pausedCount: 0,
        completedCount: 0,
        allocationsUpdated: 0,
        skipped: false,
        error: msg,
        durationMs: Date.now() - started
      };
    }
  }

  public async syncAllActiveProviders(
    trigger: "scheduler" | "manual" | "catalog" = "manual"
  ): Promise<FullProviderStatusSyncReport> {
    if (this.inFlightSync) {
      return this.inFlightSync;
    }

    this.inFlightSync = (async () => {
      const [goweb, surveysherpa] = await Promise.all([
        this.syncActiveGoWebSurveys(),
        this.syncActiveSherpaSurveys()
      ]);

      const report: FullProviderStatusSyncReport = {
        lastRunAt: new Date().toISOString(),
        trigger,
        goweb,
        surveysherpa
      };
      this.lastReport = report;

      const deactivatedTotal =
        goweb.pausedCount +
        goweb.completedCount +
        surveysherpa.pausedCount +
        surveysherpa.completedCount;

      if (deactivatedTotal > 0 || trigger === "manual") {
        logger.info(
          `Provider active-status sync (${trigger}): GoWeb checked=${goweb.checkedActiveCount} deactivated=${
            goweb.pausedCount + goweb.completedCount
          }, Sherpa checked=${surveysherpa.checkedActiveCount} deactivated=${
            surveysherpa.pausedCount + surveysherpa.completedCount
          }`
        );
      }

      return report;
    })();

    try {
      return await this.inFlightSync;
    } finally {
      this.inFlightSync = null;
    }
  }

  public startScheduler(): void {
    if (this.timer) return;
    const intervalMs = Math.max(
      30_000,
      Number(env.PROVIDER_STATUS_SYNC_INTERVAL_MS ?? 180_000)
    );

    this.bootTimer = setTimeout(() => {
      this.bootTimer = null;
      void this.syncAllActiveProviders("scheduler");
    }, 15_000);
    this.bootTimer.unref();

    this.timer = setInterval(() => {
      void this.syncAllActiveProviders("scheduler");
    }, intervalMs);
    this.timer.unref();

    logger.info(
      `Provider active-status sync scheduler started (interval=${Math.round(intervalMs / 1000)}s)`
    );
  }

  public stopScheduler(): void {
    if (this.bootTimer) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export const providerStatusSyncService = new ProviderStatusSyncService();
