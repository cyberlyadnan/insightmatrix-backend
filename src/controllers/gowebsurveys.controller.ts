import { asyncHandler } from "../utils/asyncHandler";
import { sendResponse } from "../utils/ApiResponse";
import { ApiError } from "../utils/ApiError";
import { goWebSurveysService } from "../services/providers/gowebsurveys.service";
import { goWebSurveysSyncService } from "../services/providers/gowebsurveys-sync.service";
import { providerStatusSyncService } from "../services/providers/provider-status-sync.service";

/**
 * Check GoWebSurveys connection status and credential validity
 */
export const getGoWebSurveysStatus = asyncHandler(async (_req, res) => {
  const status = await goWebSurveysService.testConnection();
  sendResponse(res, {
    statusCode: 200,
    message: status.message,
    data: {
      ...status,
      baseUrl: goWebSurveysService.getBaseUrl(),
      payloadId: goWebSurveysService.getPayloadId(),
      hasKeyConfigured: Boolean(goWebSurveysService.getApiKey())
    }
  });
});

/**
 * Update runtime GoWebSurveys credentials (Authorization key, payload ID, baseUrl)
 */
export const postGoWebSurveysCredentials = asyncHandler(async (req, res) => {
  const { apiKey, payloadId, baseUrl } = req.body as {
    apiKey?: string;
    payloadId?: string | number;
    baseUrl?: string;
  };
  if (!apiKey || typeof apiKey !== "string") {
    throw new ApiError(400, "apiKey is required");
  }
  if (!payloadId || !String(payloadId).trim()) {
    throw new ApiError(400, "payloadId is required");
  }

  goWebSurveysService.setCredentials(apiKey, String(payloadId), baseUrl);
  const status = await goWebSurveysService.testConnection();

  sendResponse(res, {
    statusCode: 200,
    message: "GoWebSurveys credentials updated",
    data: {
      ...status,
      baseUrl: goWebSurveysService.getBaseUrl(),
      payloadId: goWebSurveysService.getPayloadId(),
      hasKeyConfigured: Boolean(goWebSurveysService.getApiKey())
    }
  });
});

/**
 * Get GoWebSurveys global definitions (countries, languages, survey statuses, redirect statuses, study types)
 */
export const getGoWebSurveysDefinitions = asyncHandler(async (_req, res) => {
  const definitions = await goWebSurveysService.getDefinitions();
  sendResponse(res, {
    statusCode: 200,
    message: "GoWebSurveys definitions retrieved",
    data: definitions
  });
});

/**
 * Get GoWebSurveys profile questions
 */
export const getGoWebSurveysProfileQuestions = asyncHandler(async (_req, res) => {
  const questions = await goWebSurveysService.getProfileQuestions();
  sendResponse(res, {
    statusCode: 200,
    message: "Profile questions retrieved",
    data: questions
  });
});

/**
 * Get GoWebSurveys profile answers for a question key
 */
export const postGoWebSurveysProfileAnswers = asyncHandler(async (req, res) => {
  const { profileQuestionKey } = req.body as { profileQuestionKey?: string };
  if (!profileQuestionKey?.trim()) {
    throw new ApiError(400, "profileQuestionKey is required");
  }
  const answers = await goWebSurveysService.getProfileAnswers(profileQuestionKey.trim());
  sendResponse(res, {
    statusCode: 200,
    message: "Profile answers retrieved",
    data: answers
  });
});

/**
 * Get remote GoWebSurveys active catalog augmented with quota & local import status
 */
export const getGoWebSurveysRemoteSurveys = asyncHandler(async (req, res) => {
  try {
    const includeQuotas = req.query.includeQuotas === "true";
    const data = await goWebSurveysSyncService.getRemoteSurveysWithLocalStatus(includeQuotas);
    sendResponse(res, {
      statusCode: 200,
      message: "GoWebSurveys retrieved",
      data
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    const msgLower = msg.toLowerCase();
    if (
      msgLower.includes("unauthorized") ||
      msgLower.includes("invalid") ||
      msgLower.includes("auth") ||
      msgLower.includes("verify your request") ||
      msgLower.includes("401")
    ) {
      return sendResponse(res, {
        statusCode: 200,
        message: msg,
        data: {
          surveys: [],
          countries: [],
          requiresValidKey: true
        }
      });
    }
    throw err;
  }
});

/**
 * Get full details (qualifications + live quota groups) for one GoWebSurveys survey
 */
export const getGoWebSurveysDetails = asyncHandler(async (req, res) => {
  const surveyId = String(req.params.id ?? "").trim();
  if (!surveyId) throw new ApiError(400, "Valid survey ID is required");

  const details = await goWebSurveysSyncService.getSurveyFullDetails(surveyId);
  sendResponse(res, {
    statusCode: 200,
    message: "GoWebSurveys details retrieved",
    data: details
  });
});

/**
 * Poll live quotaStatus and sync local PanelSurvey if imported
 */
export const getGoWebSurveysQuotaStatus = asyncHandler(async (req, res) => {
  const surveyId = String(req.params.id ?? "").trim();
  if (!surveyId) throw new ApiError(400, "Valid survey ID is required");

  const result = await goWebSurveysSyncService.syncSurveyQuotas(surveyId);
  sendResponse(res, {
    statusCode: 200,
    message: "Quota status retrieved",
    data: result
  });
});

/**
 * Register entry link with InsightMatrix callback URLs on GoWebSurveys
 */
export const postRegisterGoWebSurveysEntryLink = asyncHandler(async (req, res) => {
  const surveyId = String(req.params.id ?? "").trim();
  if (!surveyId) throw new ApiError(400, "Valid survey ID is required");

  const { callbackOrigin, useStaticLink } = req.body as {
    callbackOrigin?: string;
    useStaticLink?: 0 | 1;
  };
  const registered = await goWebSurveysSyncService.registerEntryLinkForSurvey(
    surveyId,
    callbackOrigin,
    useStaticLink === 1 ? 1 : 0
  );

  sendResponse(res, {
    statusCode: 200,
    message: "Survey entry link registered",
    data: {
      ...registered,
      callbackLinks: goWebSurveysSyncService.buildCallbackLinks(surveyId, callbackOrigin)
    }
  });
});

/**
 * Fetch reconciled respondent IDs for a survey
 */
export const getGoWebSurveysReconcile = asyncHandler(async (req, res) => {
  const surveyId = String(req.params.id ?? "").trim();
  if (!surveyId) throw new ApiError(400, "Valid survey ID is required");

  const result = await goWebSurveysService.reconcileList(surveyId);
  sendResponse(res, {
    statusCode: 200,
    message: "Reconciled IDs retrieved",
    data: result
  });
});

/**
 * Import single GoWebSurveys study into InsightMatrix PanelSurvey
 */
export const importSingleGoWebSurvey = asyncHandler(async (req, res) => {
  const surveyId = String(req.params.id ?? "").trim();
  if (!surveyId) throw new ApiError(400, "Valid survey ID is required");

  const { autoActivate, defaultStatus, surveyAudience, callbackOrigin } = req.body as {
    autoActivate?: boolean;
    defaultStatus?: "draft" | "active" | "paused";
    surveyAudience?: "public" | "internal" | "private";
    callbackOrigin?: string;
  };

  const result = await goWebSurveysSyncService.importSurveyById(surveyId, {
    autoActivate: Boolean(autoActivate),
    defaultStatus,
    surveyAudience: surveyAudience || "internal",
    callbackOrigin
  });

  sendResponse(res, {
    statusCode: 201,
    message: result.isNew
      ? "GoWebSurveys study imported successfully"
      : "GoWebSurveys study updated successfully",
    data: result
  });
});

/**
 * Import explicitly selected GoWebSurveys studies into InsightMatrix PanelSurvey
 */
export const postImportSelectedGoWebSurveys = asyncHandler(async (req, res) => {
  const { surveyIds, autoActivate, syncQualifications, defaultStatus, surveyAudience, callbackOrigin } =
    req.body as {
      surveyIds?: Array<string | number>;
      autoActivate?: boolean;
      syncQualifications?: boolean;
      defaultStatus?: "draft" | "active" | "paused";
      surveyAudience?: "public" | "internal" | "private";
      callbackOrigin?: string;
    };

  if (!Array.isArray(surveyIds) || surveyIds.length === 0) {
    throw new ApiError(400, "Select at least one GoWebSurveys study ID to import");
  }

  const result = await goWebSurveysSyncService.syncSelectedSurveys(surveyIds, {
    autoActivate: Boolean(autoActivate),
    syncQualifications: syncQualifications !== false,
    defaultStatus,
    surveyAudience: surveyAudience || "internal",
    callbackOrigin
  });

  sendResponse(res, {
    statusCode: 200,
    message: `Imported selected surveys: ${result.created} created, ${result.updated} updated${
      result.failed ? `, ${result.failed} failed` : ""
    }`,
    data: result
  });
});

/**
 * Remove a manually imported GoWebSurveys study from InsightMatrix PanelSurvey
 */
export const deleteImportedGoWebSurvey = asyncHandler(async (req, res) => {
  const surveyId = String(req.params.id ?? "").trim();
  if (!surveyId) throw new ApiError(400, "Valid survey ID is required");

  const result = await goWebSurveysSyncService.removeImportedSurvey(surveyId);
  sendResponse(res, {
    statusCode: 200,
    message: result.removed
      ? `Removed GoWebSurveys #${surveyId} from platform catalog`
      : `GoWebSurveys #${surveyId} was not found in platform catalog`,
    data: result
  });
});

/**
 * Sync selected GoWebSurveys studies (blind bulk sync-all is disabled to avoid mass auto-imports)
 */
export const postSyncAllGoWebSurveys = asyncHandler(async (req, res) => {
  const { surveyIds, autoActivate, syncQualifications, defaultStatus, surveyAudience, callbackOrigin } =
    req.body as {
      surveyIds?: Array<string | number>;
      autoActivate?: boolean;
      syncQualifications?: boolean;
      defaultStatus?: "draft" | "active" | "paused";
      surveyAudience?: "public" | "internal" | "private";
      callbackOrigin?: string;
    };

  if (!Array.isArray(surveyIds) || surveyIds.length === 0) {
    throw new ApiError(
      400,
      "Bulk auto-sync is disabled. Select specific surveys manually to import."
    );
  }

  const result = await goWebSurveysSyncService.syncSelectedSurveys(surveyIds, {
    autoActivate: Boolean(autoActivate),
    syncQualifications: syncQualifications !== false,
    defaultStatus,
    surveyAudience: surveyAudience || "internal",
    callbackOrigin
  });

  sendResponse(res, {
    statusCode: 200,
    message: `Sync complete: ${result.created} created, ${result.updated} updated, ${result.failed} failed`,
    data: result
  });
});

/**
 * Check locally active GoWebSurveys studies and mark any closed/inactive remote ones inactive locally
 */
export const postSyncActiveGoWebStatuses = asyncHandler(async (_req, res) => {
  const result = await providerStatusSyncService.syncActiveGoWebSurveys();
  sendResponse(res, {
    statusCode: 200,
    message: result.error
      ? `GoWeb status sync skipped safely: ${result.error}`
      : `Checked ${result.checkedActiveCount} active GoWeb survey(s); deactivated ${
          result.pausedCount + result.completedCount
        }`,
    data: result
  });
});
