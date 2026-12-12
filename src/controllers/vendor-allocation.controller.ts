import { asyncHandler } from "../utils/asyncHandler";
import { sendResponse } from "../utils/ApiResponse";
import { vendorAllocationService } from "../services/vendor-allocation/vendor-allocation.service";
import {
  fetchAllocationAnalytics,
  fetchSurveyLevelVendorAnalytics
} from "../services/vendor-allocation/allocation-analytics.service";
import {
  toVendorSurveyAllocationDto
} from "../utils/vendor-allocation.dto";

function mapAllocationListItem(doc: Record<string, unknown>) {
  const survey = doc.panelSurveyId as Record<string, unknown> | undefined;
  const vendor = doc.vendorId as Record<string, unknown> | undefined;
  return toVendorSurveyAllocationDto(doc, {
    panelSurvey: survey && survey._id ? survey : null,
    vendor: vendor && vendor._id ? vendor : null
  });
}

export const listVendorAllocations = asyncHandler(async (req, res) => {
  const result = await vendorAllocationService.list(req.validatedQuery ?? req.query);
  sendResponse(res, {
    data: result.items.map((item) => mapAllocationListItem(item as Record<string, unknown>)),
    meta: result.meta
  });
});

export const getVendorAllocation = asyncHandler(async (req, res) => {
  const doc = await vendorAllocationService.getById(req.params.id);
  sendResponse(res, { data: mapAllocationListItem(doc as Record<string, unknown>) });
});

export const createVendorAllocation = asyncHandler(async (req, res) => {
  const result = await vendorAllocationService.create({
    ...req.body,
    createdBy: req.user._id
  });
  sendResponse(res, {
    statusCode: result.skipped ? 200 : 201,
    message: result.skipped ? "Survey already assigned to this vendor; skipped" : "Allocation created",
    data: mapAllocationListItem(result.allocation as Record<string, unknown>),
    meta: { skipped: result.skipped }
  });
});

export const createVendorAllocationsBatch = asyncHandler(async (req, res) => {
  const { allocations } = req.body as {
    allocations: Array<Parameters<typeof vendorAllocationService.create>[0]>;
  };
  const created: Record<string, unknown>[] = [];
  const errors: string[] = [];
  let skipped = 0;

  for (const item of allocations) {
    try {
      const result = await vendorAllocationService.create({
        ...item,
        createdBy: req.user._id
      });
      if (result.skipped) {
        skipped += 1;
      } else if (result.allocation) {
        created.push(mapAllocationListItem(result.allocation as Record<string, unknown>));
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${item.panelSurveyId}: ${msg}`);
    }
  }

  if (created.length === 0 && skipped === 0 && errors.length > 0) {
    res.status(400).json({
      success: false,
      message: errors[0],
      data: { created: [], skipped, failed: errors.length, errors }
    });
    return;
  }

  sendResponse(res, {
    statusCode: created.length ? 201 : 200,
    message: `Created ${created.length} vendor allocation(s); skipped ${skipped} already assigned${errors.length ? ` (${errors.length} failed)` : ""}`,
    data: {
      created,
      skipped,
      failed: errors.length,
      errors
    }
  });
});

export const batchDeleteVendorAllocations = asyncHandler(async (req, res) => {
  const { ids, force = true } = req.body as { ids: string[]; force?: boolean };
  let deleted = 0;
  const errors: string[] = [];
  for (const id of ids) {
    try {
      await vendorAllocationService.remove(id, Boolean(force));
      deleted += 1;
    } catch (err: unknown) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  sendResponse(res, {
    message: `Removed ${deleted} vendor allocation(s)`,
    data: { deleted, failed: errors.length, errors }
  });
});

export const updateVendorAllocation = asyncHandler(async (req, res) => {
  const doc = await vendorAllocationService.update(req.params.id, {
    ...req.body,
    updatedBy: req.user._id
  });
  sendResponse(res, {
    message: "Allocation updated",
    data: mapAllocationListItem(doc as Record<string, unknown>)
  });
});

export const pauseVendorAllocation = asyncHandler(async (req, res) => {
  const doc = await vendorAllocationService.pause(req.params.id, req.user._id);
  sendResponse(res, {
    message: "Allocation paused",
    data: mapAllocationListItem(doc as Record<string, unknown>)
  });
});

export const resumeVendorAllocation = asyncHandler(async (req, res) => {
  const doc = await vendorAllocationService.resume(req.params.id, req.user._id);
  sendResponse(res, {
    message: "Allocation resumed",
    data: mapAllocationListItem(doc as Record<string, unknown>)
  });
});

export const closeVendorAllocation = asyncHandler(async (req, res) => {
  const doc = await vendorAllocationService.close(req.params.id, req.user._id);
  sendResponse(res, {
    message: "Allocation closed",
    data: mapAllocationListItem(doc as Record<string, unknown>)
  });
});

export const deleteVendorAllocation = asyncHandler(async (req, res) => {
  const force = req.query.force === "true";
  await vendorAllocationService.remove(req.params.id, force);
  sendResponse(res, { message: "Allocation removed" });
});

export const getVendorAllocationAnalytics = asyncHandler(async (req, res) => {
  const data = await fetchAllocationAnalytics(req.params.id);
  sendResponse(res, { data });
});

export const getPanelSurveyVendorAllocations = asyncHandler(async (req, res) => {
  const result = await vendorAllocationService.list({
    panelSurveyId: req.params.surveyId,
    page: Number(req.query.page) || 1,
    pageSize: Number(req.query.pageSize) || 50
  });
  sendResponse(res, {
    data: result.items.map((item) => mapAllocationListItem(item as Record<string, unknown>)),
    meta: result.meta
  });
});

export const getPanelSurveyVendorAllocationSummary = asyncHandler(async (req, res) => {
  const data = await fetchSurveyLevelVendorAnalytics(req.params.surveyId);
  sendResponse(res, { data });
});
