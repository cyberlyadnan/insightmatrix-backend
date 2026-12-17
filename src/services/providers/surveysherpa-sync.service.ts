import { Types } from "mongoose";
import { SurveyCompany } from "../../models/SurveyCompany";
import { PanelSurvey } from "../../models/PanelSurvey";
import { VendorSurveyAllocation } from "../../models/VendorSurveyAllocation";
import { logger } from "../../config/logger";
import { surveySherpaService } from "./surveysherpa.service";
import type {
  SurveySherpaSurveyDetails,
  SurveySherpaSurveySummary
} from "../../types/surveysherpa.types";
import { generatePublicSurveyName } from "../../utils/panel-survey-name";
import { providerStatusSyncService } from "./provider-status-sync.service";

export interface SyncSurveysOptions {
  autoActivate?: boolean;
  defaultStatus?: "draft" | "active" | "paused";
  syncQualifications?: boolean;
  surveyAudience?: "public" | "internal" | "private";
}

export interface SyncSurveysResult {
  totalRemote: number;
  created: number;
  updated: number;
  failed: number;
  errors: string[];
  importedSurveyIds?: Record<string, string>;
}

export interface RemoteSurveyWithStatus extends SurveySherpaSurveySummary {
  isImported: boolean;
  localSurveyId?: string;
  localStatus?: string;
  localRemainingQuota?: number;
}

export class SurveySherpaSyncService {
  private cachedProviderId: Types.ObjectId | null = null;

  /**
   * Ensure SurveySherpa exists in SurveyCompany collection
   */
  public async ensureSurveySherpaCompany(): Promise<Types.ObjectId> {
    if (this.cachedProviderId) {
      return this.cachedProviderId;
    }
    const existingCompany = await SurveyCompany.findOne({ companyCode: "SURVEYSHERPA" })
      .select("_id")
      .lean();
    if (existingCompany?._id) {
      this.cachedProviderId = existingCompany._id;
      return existingCompany._id;
    }
    const company = await SurveyCompany.findOneAndUpdate(
      { companyCode: "SURVEYSHERPA" },
      {
        $setOnInsert: {
          companyCode: "SURVEYSHERPA",
          companyName: "SurveySherpa",
          providerType: "api_partner",
          status: "active",
          websiteUrl: "https://surveysherpa.com",
          contactPersonName: "SurveySherpa Partner Desk",
          companyEmail: "support@surveysherpa.com",
          notes: "Automated integration via SurveySherpa Suppliers API"
        }
      },
      { upsert: true, new: true }
    );
    this.cachedProviderId = company._id;
    return company._id;
  }

  /**
   * Fetch all remote surveys from SurveySherpa and augment with local import status
   */
  public async getRemoteSurveysWithLocalStatus(): Promise<{
    surveys: RemoteSurveyWithStatus[];
    languages: { id: number; name: string }[];
  }> {
    const [remoteSurveys, languages, providerId] = await Promise.all([
      surveySherpaService.getAllSurveys(),
      surveySherpaService.getDefinitions().catch(() => []),
      this.ensureSurveySherpaCompany()
    ]);

    // Opportunistically mark locally active Sherpa studies inactive if they dropped from live surveys
    void providerStatusSyncService.syncActiveSherpaSurveys(remoteSurveys);

    // Find ALL locally imported SurveySherpa surveys (even if omitted from remote feed)
    const existing = await PanelSurvey.find({
      $or: [{ providerId }, { surveyCode: /^SS-/i }]
    })
      .select(
        "_id surveyName externalSurveyId surveyCode surveyStatus totalQuota remainingQuota externalSurveyUrl targetLanguages incidenceRate estimatedLOI revenuePerComplete notes"
      )
      .lean();

    type ExistingLocalSherpa = {
      id: string;
      surveyName: string;
      status: string;
      totalQuota: number;
      remainingQuota: number;
      externalSurveyUrl: string;
      targetLanguages: string[];
      incidenceRate: number;
      estimatedLOI: number;
      revenuePerComplete: number;
      notes: string;
    };

    const existingMap = new Map<string, ExistingLocalSherpa>();
    for (const doc of existing) {
      const extId =
        String(doc.externalSurveyId ?? "").trim() ||
        String(doc.surveyCode ?? "")
          .replace(/^SS-/i, "")
          .trim();
      if (!extId) continue;
      existingMap.set(extId, {
        id: String(doc._id),
        surveyName: String(doc.surveyName ?? `SurveySherpa Study #${extId}`),
        status: String(doc.surveyStatus ?? "active"),
        totalQuota: Number(doc.totalQuota ?? 0) || 0,
        remainingQuota: Number(doc.remainingQuota ?? 0) || 0,
        externalSurveyUrl: String(doc.externalSurveyUrl ?? ""),
        targetLanguages: Array.isArray(doc.targetLanguages) ? doc.targetLanguages : [],
        incidenceRate: Number(doc.incidenceRate ?? 0) || 0,
        estimatedLOI: Number(doc.estimatedLOI ?? 0) || 0,
        revenuePerComplete: Number(doc.revenuePerComplete ?? 0) || 0,
        notes: String(doc.notes ?? "")
      });
    }

    const langNameMap = new Map<number, string>();
    const langIdByLabel = new Map<string, number>();
    for (const l of languages) {
      const label = l.language || l.language_name || l.name || `Lang ${l.id}`;
      langNameMap.set(l.id, label);
      if (l.language) langIdByLabel.set(l.language.toLowerCase(), l.id);
    }

    const seenSurveyIds = new Set<string>();
    const surveys: RemoteSurveyWithStatus[] = (remoteSurveys || []).map((s) => {
      const sAny = s as unknown as Record<string, unknown>;
      const survey_id = Number(s?.survey_id ?? sAny?.id) || 0;
      if (survey_id > 0) seenSurveyIds.add(String(survey_id));
      const rawName = s?.survey_name ?? sAny?.name ?? sAny?.surveyName;
      const survey_name =
        rawName !== undefined && rawName !== null && String(rawName).trim() && isNaN(Number(rawName))
          ? String(rawName).trim()
          : `SurveySherpa Study #${survey_id}`;
      const match = existingMap.get(String(survey_id));
      return {
        ...s,
        survey_id,
        survey_name,
        cpi: Number(s?.cpi) || 0,
        loi: Number(s?.loi) || 0,
        ir: Number(s?.ir) || 0,
        complete_required: Number(s?.complete_required) || 0,
        isImported: !!match,
        localSurveyId: match?.id,
        localStatus: match?.status,
        localRemainingQuota: match?.remainingQuota
      };
    });

    for (const [extId, local] of existingMap.entries()) {
      if (seenSurveyIds.has(extId)) continue;
      const surveyIdNum = Number(extId) || 0;
      const langStr = (local.targetLanguages[0] ?? "").toLowerCase();
      const lang_id = langIdByLabel.get(langStr) ?? 1;
      const desc = local.notes.replace(/^SurveySherpa:\s*/i, "");
      surveys.push({
        survey_id: surveyIdNum,
        survey_name: local.surveyName,
        description: desc === "Imported from SurveySherpa" ? "" : desc,
        lang_id,
        complete_required: local.remainingQuota || local.totalQuota,
        loi: local.estimatedLOI,
        ir: local.incidenceRate,
        cpi: local.revenuePerComplete,
        url: local.externalSurveyUrl,
        isImported: true,
        localSurveyId: local.id,
        localStatus: local.status,
        localRemainingQuota: local.remainingQuota
      });
    }

    return {
      surveys,
      languages: languages.map((l) => ({
        id: l.id,
        name: l.language || l.language_name || l.name || `Lang ${l.id}`
      }))
    };
  }

  /**
   * Import a single survey by ID from SurveySherpa
   */
  public async importSurveyById(
    surveyId: number,
    options: SyncSurveysOptions = {}
  ): Promise<{ survey: unknown; isNew: boolean }> {
    const providerId = await this.ensureSurveySherpaCompany();
    let remoteSurvey: (SurveySherpaSurveySummary & { qualifications?: unknown[] }) | null = null;

    try {
      remoteSurvey = await surveySherpaService.getSurveyDetails(surveyId);
    } catch (e) {
      logger.warn(
        `Could not get survey details for survey ${surveyId}: ${
          e instanceof Error ? e.message : String(e)
        }, falling back to summary`
      );
    }

    if (!remoteSurvey) {
      const all = await surveySherpaService.getAllSurveys();
      const found = all.find((s) => Number(s.survey_id) === Number(surveyId));
      if (found) {
        remoteSurvey = { ...found, qualifications: [] };
      }
    }

    if (!remoteSurvey) {
      throw new Error(`SurveySherpa survey with ID ${surveyId} was not found on remote server`);
    }

    return this.upsertPanelSurvey(remoteSurvey, providerId, options);
  }

  /**
   * Sync all surveys from SurveySherpa
   */
  public async syncAllSurveys(options: SyncSurveysOptions = {}): Promise<SyncSurveysResult> {
    const [providerId, remoteSurveys] = await Promise.all([
      this.ensureSurveySherpaCompany(),
      surveySherpaService.getAllSurveys(),
      surveySherpaService.getDefinitions().catch(() => [])
    ]);

    let created = 0;
    let updated = 0;
    let failed = 0;
    const errors: string[] = [];
    const importedSurveyIds: Record<string, string> = {};

    const SYNC_CONCURRENCY = 6;
    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(SYNC_CONCURRENCY, Math.max(1, remoteSurveys.length)) },
      async () => {
        while (cursor < remoteSurveys.length) {
          const item = remoteSurveys[cursor++];
          try {
            let details: SurveySherpaSurveyDetails | null = null;
            if (options.syncQualifications) {
              try {
                details = await surveySherpaService.getSurveyDetails(item.survey_id);
              } catch (e) {
                logger.warn(
                  `Could not fetch details for survey ${item.survey_id}: ${
                    e instanceof Error ? e.message : String(e)
                  }`
                );
              }
            }

            const surveyToSave = details || {
              ...item,
              qualifications: []
            };

            const res = await this.upsertPanelSurvey(surveyToSave, providerId, options);
            const savedId = (res.survey as { _id?: unknown } | null)?._id;
            if (savedId) {
              importedSurveyIds[String(item.survey_id)] = String(savedId);
            }
            if (res.isNew) created++;
            else updated++;
          } catch (err: unknown) {
            failed++;
            const msg = err instanceof Error ? err.message : String(err);
            errors.push(`Survey ${item.survey_id}: ${msg}`);
            logger.error(`Error syncing survey ${item.survey_id}: ${msg}`);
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

  /**
   * Import only the explicitly selected SurveySherpa survey IDs
   */
  public async importSelectedSurveys(
    surveyIds: Array<number | string>,
    options: SyncSurveysOptions = {}
  ): Promise<SyncSurveysResult> {
    const cleanIds = Array.from(
      new Set(
        surveyIds
          .map((id) => Number(id))
          .filter((id) => Number.isFinite(id) && id > 0)
      )
    );
    if (cleanIds.length === 0) {
      return { totalRemote: 0, created: 0, updated: 0, failed: 0, errors: [], importedSurveyIds: {} };
    }

    const [providerId, remoteSurveys] = await Promise.all([
      this.ensureSurveySherpaCompany(),
      surveySherpaService.getAllSurveys().catch((): SurveySherpaSurveySummary[] => []),
      surveySherpaService.getDefinitions().catch(() => [])
    ]);

    const remoteById = new Map<number, SurveySherpaSurveySummary>();
    for (const s of remoteSurveys) {
      const sAny = s as unknown as Record<string, unknown>;
      const sid = Number(s?.survey_id ?? sAny?.id) || 0;
      if (sid > 0) remoteById.set(sid, s);
    }

    let created = 0;
    let updated = 0;
    let failed = 0;
    const errors: string[] = [];
    const importedSurveyIds: Record<string, string> = {};

    const SYNC_CONCURRENCY = 6;
    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(SYNC_CONCURRENCY, cleanIds.length) },
      async () => {
        while (cursor < cleanIds.length) {
          const surveyId = cleanIds[cursor++];
          try {
            let details: SurveySherpaSurveyDetails | null = null;
            if (options.syncQualifications !== false) {
              try {
                details = await surveySherpaService.getSurveyDetails(surveyId);
              } catch {
                // fallback to summary below
              }
            }
            const summary = remoteById.get(surveyId);
            const surveyToSave = details || (summary ? { ...summary, qualifications: [] } : null);
            if (!surveyToSave) {
              throw new Error(`SurveySherpa survey #${surveyId} was not found on remote server`);
            }

            const res = await this.upsertPanelSurvey(surveyToSave, providerId, options);
            const savedId = (res.survey as { _id?: unknown } | null)?._id;
            if (savedId) {
              importedSurveyIds[String(surveyId)] = String(savedId);
            }
            if (res.isNew) created++;
            else updated++;
          } catch (err: unknown) {
            failed++;
            const msg = err instanceof Error ? err.message : String(err);
            errors.push(`Survey ${surveyId}: ${msg}`);
            logger.error(`Error importing SurveySherpa #${surveyId}: ${msg}`);
          }
        }
      }
    );
    await Promise.all(workers);

    return {
      totalRemote: cleanIds.length,
      created,
      updated,
      failed,
      errors,
      importedSurveyIds
    };
  }

  /**
   * Upsert SurveySherpa record into PanelSurvey
   */
  private async upsertPanelSurvey(
    remote: SurveySherpaSurveySummary & { qualifications?: unknown[] },
    providerId: Types.ObjectId,
    options: SyncSurveysOptions
  ): Promise<{ survey: unknown; isNew: boolean }> {
    const surveyIdNum = Number(remote.survey_id);
    const externalSurveyId = String(surveyIdNum);
    const surveyCode = `SS-${surveyIdNum}`.toUpperCase();
    const targetStatus = options.defaultStatus || (options.autoActivate ? "active" : "draft");
    const targetAudience = options.surveyAudience || "internal";

    const existing = await PanelSurvey.findOne({
      $or: [{ externalSurveyId, providerId }, { surveyCode }]
    });

    const loi = Number(remote.loi) || 10;
    const ir = Number(remote.ir) || 50;
    const cpi = Number(remote.cpi) || 1.0;
    const quota = Number(remote.complete_required) || 100;
    const rawUrl = String(remote.url || "").trim();

    // Map language id to country and language code via definitions cache
    let langDef: { country_code?: string; language?: string } | undefined;
    try {
      const defs = await surveySherpaService.getDefinitions();
      langDef = defs.find((d) => d.id === remote.lang_id);
    } catch {
      // ignore
    }

    const targetCountries: string[] = [];
    if (langDef?.country_code) {
      targetCountries.push(langDef.country_code.toUpperCase());
    } else if (remote.lang_id === 1) {
      targetCountries.push("US");
    }

    const targetLanguages: string[] = [];
    if (langDef?.language) {
      targetLanguages.push(langDef.language);
    } else if (remote.lang_id === 1) {
      targetLanguages.push("en-US");
    }

    // Parse qualifications if present (e.g. AGE, GENDER)
    let targetAgeMin: number | null = null;
    let targetAgeMax: number | null = null;
    let targetGender: "all" | "male" | "female" = "all";

    if (Array.isArray(remote.qualifications)) {
      for (const q of remote.qualifications as any[]) {
        const key = String(q?.questionKey || q?.question_key || "").toUpperCase();
        const text = String(q?.questionText || q?.question_text || "").toLowerCase();

        // Age qualification
        if (key === "AGE" || text.includes("age")) {
          const opts = q?.options || [];
          if (opts.length > 0) {
            const str = String(opts[0]).trim();
            const match = str.match(/^(\d+)\s*-\s*(\d+)$/);
            if (match) {
              targetAgeMin = parseInt(match[1], 10);
              targetAgeMax = parseInt(match[2], 10);
            } else {
              const num = parseInt(str, 10);
              if (!isNaN(num)) targetAgeMin = num;
            }
          }
        }

        // Gender qualification (1: Male, 2: Female)
        if (key === "GENDER" || text.includes("gender")) {
          const opts = (q?.options || []).map((o: any) => String(o).trim());
          const hasMale = opts.includes("1") || opts.some((o: string) => o.toLowerCase() === "male");
          const hasFemale = opts.includes("2") || opts.some((o: string) => o.toLowerCase() === "female");
          if (hasMale && !hasFemale) {
            targetGender = "male";
          } else if (hasFemale && !hasMale) {
            targetGender = "female";
          } else {
            targetGender = "all";
          }
        }
      }
    }

    const rawName =
      remote.survey_name !== undefined && remote.survey_name !== null
        ? String(remote.survey_name).trim()
        : "";
    const surveyName =
      rawName && isNaN(Number(rawName))
        ? rawName
        : `SurveySherpa Study #${surveyIdNum}`;

    const rawDesc = remote.description ? String(remote.description).trim() : "";

    const updateDoc: Record<string, unknown> = {
      surveyName,
      publicSurveyName: generatePublicSurveyName(surveyCode, externalSurveyId),
      surveyCode,
      externalSurveyId,
      providerId,
      surveyAudience: targetAudience,
      externalSurveyUrl: rawUrl,
      supplierProjectPid: externalSurveyId,
      trackingParameterName: "toid",
      participantQueryParam: "toid",
      incidenceRate: Math.min(100, Math.max(0, ir)),
      estimatedLOI: loi,
      revenuePerComplete: cpi,
      companyBillingAmount: cpi,
      totalQuota: quota,
      targetCountries,
      targetLanguages,
      targetGender,
      notes: rawDesc ? `SurveySherpa: ${rawDesc}` : "Imported from SurveySherpa"
    };

    if (targetAgeMin !== null) updateDoc.targetAgeMin = targetAgeMin;
    if (targetAgeMax !== null) updateDoc.targetAgeMax = targetAgeMax;

    if (!existing) {
      updateDoc.surveyStatus = targetStatus;
      updateDoc.remainingQuota = quota;

      const createdDoc = await PanelSurvey.create(updateDoc);
      return { survey: createdDoc, isNew: true };
    }

    // Preserve existing remainingQuota if active, or update if new quota is higher
    if (existing.remainingQuota === undefined || existing.remainingQuota === null) {
      updateDoc.remainingQuota = quota;
    }

    const updatedDoc = await PanelSurvey.findByIdAndUpdate(
      existing._id,
      { $set: updateDoc },
      { new: true }
    );

    return { survey: updatedDoc, isNew: false };
  }

  /**
   * Sync real-time stats for a survey
   */
  public async syncSurveyStats(surveyId: number): Promise<{
    stats: unknown;
    updated: boolean;
  }> {
    const stats = await surveySherpaService.getSurveyStats(surveyId);
    if (!stats) {
      return { stats: null, updated: false };
    }

    const survey = await PanelSurvey.findOne({
      externalSurveyId: String(surveyId)
    });

    if (survey) {
      const remaining = Math.max(0, survey.totalQuota - stats.total_completes);
      survey.remainingQuota = remaining;
      if (remaining <= 0 && survey.surveyStatus === "active") {
        survey.surveyStatus = "completed";
      }
      await survey.save();
      return { stats, updated: true };
    }

    return { stats, updated: false };
  }

  /**
   * Remove an imported SurveySherpa survey and its vendor allocations from local IMX catalog
   */
  public async removeImportedSurvey(
    surveyId: number
  ): Promise<{ removed: boolean; deletedAllocations: number }> {
    const idStr = String(surveyId).trim();
    const providerId = await this.ensureSurveySherpaCompany();
    const doc = await PanelSurvey.findOne({
      $or: [
        { providerId, externalSurveyId: idStr },
        { surveyCode: `SS-${idStr}`.toUpperCase() }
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
}

export const surveySherpaSyncService = new SurveySherpaSyncService();
