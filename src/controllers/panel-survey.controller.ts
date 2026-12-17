import { Types } from "mongoose";
import { asyncHandler } from '../utils/asyncHandler';
import { sendResponse } from '../utils/ApiResponse';
import { executePanelSurveySeed } from '../seeds/panel-surveys.seed';
import { panelSurveyService } from '../services/panel-survey.service';
import {
  fetchPanelSurveyAnalyticsReport,
  recordRoutingEvent
} from '../services/panel-survey-analytics.service';
import { VendorSurveyAllocation } from '../models/VendorSurveyAllocation';
import { providerStatusSyncService } from '../services/providers/provider-status-sync.service';
import { toPanelSurveyDto, toPanelSurveyPublicDto } from '../utils/panel-survey.dto';

export const listPanelSurveys = asyncHandler(async (req, res) => {
  const queryParams = (req.validatedQuery ?? req.query) as Record<string, unknown>;
  const summary = queryParams.summary === true || queryParams.summary === "true";
  const result = await panelSurveyService.list(queryParams);
  const items = result.items.map((item) => toPanelSurveyDto(item));

  if (summary) {
    sendResponse(res, {
      data: items,
      meta: result.meta
    });
    return;
  }

  const objectIds = result.items
    .map((item) => item._id)
    .filter(Boolean)
    .map((id) => (id instanceof Types.ObjectId ? id : new Types.ObjectId(String(id))));

  const stats =
    objectIds.length === 0
      ? []
      : await VendorSurveyAllocation.aggregate([
          { $match: { panelSurveyId: { $in: objectIds } } },
          {
            $group: {
              _id: "$panelSurveyId",
              vendorCount: { $sum: 1 },
              liveCompletes: { $sum: "$completedCount" }
            }
          }
        ]);

  const bySurvey = new Map(
    stats.map((row) => [
      String(row._id),
      {
        vendorCount: Number(row.vendorCount ?? 0),
        liveCompletes: Number(row.liveCompletes ?? 0)
      }
    ])
  );

  sendResponse(res, {
    data: items.map((dto) => {
      const s = bySurvey.get(dto.id);
      return {
        ...dto,
        vendorCount: s?.vendorCount ?? 0,
        liveCompletes: s?.liveCompletes ?? 0
      };
    }),
    meta: result.meta
  });
});

export const getPanelSurveyAnalytics = asyncHandler(async (req, res) => {
  const data = await fetchPanelSurveyAnalyticsReport(req.params.id);
  sendResponse(res, { data });
});

export const postPanelSurveyRoutingEvent = asyncHandler(async (req, res) => {
  const doc = await recordRoutingEvent(req.params.id, req.body);
  sendResponse(res, {
    statusCode: 201,
    message: "Event recorded",
    data: { id: String(doc._id) }
  });
});

export const getPanelSurvey = asyncHandler(async (req, res) => {
  const doc = await panelSurveyService.getById(req.params.id);
  sendResponse(res, { data: toPanelSurveyDto(doc.toObject()) });
});

export const getPublicPanelSurvey = asyncHandler(async (req, res) => {
  const doc = await panelSurveyService.getPublicById(req.params.id);
  sendResponse(res, { data: toPanelSurveyPublicDto(doc.toObject()) });
});

export const createPanelSurvey = asyncHandler(async (req, res) => {
  const doc = await panelSurveyService.create({
    ...req.body,
    createdBy: req.user._id
  });
  sendResponse(res, {
    statusCode: 201,
    message: "Survey created",
    data: toPanelSurveyDto(doc.toObject())
  });
});

export const updatePanelSurvey = asyncHandler(async (req, res) => {
  const doc = await panelSurveyService.updateById(req.params.id, req.body);
  sendResponse(res, { message: "Survey updated", data: toPanelSurveyDto(doc.toObject()) });
});

export const patchPanelSurveyStatus = asyncHandler(async (req, res) => {
  const doc = await panelSurveyService.setStatus(req.params.id, req.body.surveyStatus);
  sendResponse(res, { message: "Survey status updated", data: toPanelSurveyDto(doc.toObject()) });
});

export const deletePanelSurvey = asyncHandler(async (req, res) => {
  await panelSurveyService.deleteById(req.params.id);
  sendResponse(res, { message: "Survey deleted" });
});

export const batchDeletePanelSurveys = asyncHandler(async (req, res) => {
  const { ids } = req.body as { ids: string[] };
  const result = await panelSurveyService.deleteManyByIds(ids);
  sendResponse(res, {
    message: `Deleted ${result.deleted} survey(s)`,
    data: result
  });
});

/** Upsert built-in demo panel surveys (dev/QA). Admin or survey_manager only. */
export const seedDemoPanelSurveys = asyncHandler(async (_req, res) => {
  const result = await executePanelSurveySeed();
  sendResponse(res, {
    message: "Panel survey seed finished",
    data: result
  });
});

/** Get latest provider active-status sync report */
export const getProviderStatusSyncReport = asyncHandler(async (_req, res) => {
  sendResponse(res, {
    data: providerStatusSyncService.getLastReport()
  });
});

/** Trigger active-status sync for both GoWebSurveys and SurveySherpa */
export const postTriggerProviderStatusSync = asyncHandler(async (_req, res) => {
  const report = await providerStatusSyncService.syncAllActiveProviders("manual");
  const totalDeactivated =
    report.goweb.pausedCount +
    report.goweb.completedCount +
    report.surveysherpa.pausedCount +
    report.surveysherpa.completedCount;
  sendResponse(res, {
    message: `Provider sync checked ${
      report.goweb.checkedActiveCount + report.surveysherpa.checkedActiveCount
    } active survey(s) and deactivated ${totalDeactivated}`,
    data: report
  });
});
