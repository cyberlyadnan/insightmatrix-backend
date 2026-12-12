import assert from "node:assert/strict";
import { afterEach, test, mock } from "node:test";
import { VendorSurveyAllocation } from "../src/models/VendorSurveyAllocation";
import { VendorRespondentSession } from "../src/models/VendorRespondentSession";
import { vendorRepository } from "../src/repositories/vendor.repository";
import { fetchVendorLiveInventory, parseDateBounds } from "../src/services/vendor-portal-reports.service";
import { vendorPortalService } from "../src/services/vendor-portal.service";
import { vendorDashboardQuerySchema, vendorHourlyReportQuerySchema, vendorApiTrafficReportQuerySchema, vendorPortalAllocationIdParamsSchema } from "../src/validations/vendor-allocation.validation";
const id = "507f1f77bcf86cd799439011";
afterEach(() => mock.restoreAll());

test("dashboard, report and bodyless allocation requests pass route validation", () => {
  for (const schema of [vendorDashboardQuerySchema, vendorHourlyReportQuerySchema, vendorApiTrafficReportQuerySchema]) {
    assert.equal(schema.validate({params:{},query:{dateFrom:"2026-12-01T00:00:00.000Z",dateTo:"2026-12-12T23:59:59.999Z"}}).error, undefined);
  }
  assert.equal(vendorPortalAllocationIdParamsSchema.validate({params:{allocationId:id},query:{}}).error, undefined);
});

test("date-only bounds are UTC and invalid/reversed ranges return actionable errors", () => {
  const bounds = parseDateBounds({dateFrom:"2026-12-01",dateTo:"2026-12-12"});
  assert.equal(bounds.start?.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(bounds.end?.toISOString(), "2026-12-12T23:59:59.999Z");
  assert.throws(() => parseDateBounds({dateFrom:"invalid"}), /Invalid report date/);
  assert.throws(() => parseDateBounds({dateFrom:"2026-12-12",dateTo:"2026-12-01"}), /Start date/);
});

test("live inventory is capped by both survey and allocation remaining, excluding exhausted surveys", async () => {
  const rows = [
    {allocatedQuota:133,completedCount:0,liveRemainingQuota:133,vendorCpi:2,panelSurveyId:{_id:id,surveyStatus:"active",remainingQuota:30,targetCountries:["US"]}},
    {allocatedQuota:230,completedCount:225,liveRemainingQuota:230,vendorCpi:2,panelSurveyId:{_id:id,surveyStatus:"active",remainingQuota:100,targetCountries:["GB"]}},
    {allocatedQuota:133,completedCount:0,liveRemainingQuota:133,panelSurveyId:{_id:id,surveyStatus:"active",remainingQuota:0,targetCountries:["CA"]}}
  ];
  mock.method(VendorSurveyAllocation,"find",()=>({populate:()=>({select:()=>({lean:async()=>rows})})}));
  const result=await fetchVendorLiveInventory(id);
  assert.equal(result.summary.totalLiveInventories,35);
  assert.equal(result.items.find(r=>r.countryCode==="US")?.liveInventories,30);
  assert.equal(result.items.find(r=>r.countryCode==="GB")?.liveInventories,5);
  assert.equal(result.items.some(r=>r.countryCode==="CA"),false);
});

test("filtered dashboard preserves account payout balance instead of replacing it with period earnings", async () => {
  mock.method(vendorRepository,"findById",async()=>({_id:id,totalPayoutDue:7}));
  mock.method(VendorSurveyAllocation,"find",()=>({select:()=>({lean:async()=>[{_id:id,status:"active",vendorCpi:2}]})}));
  mock.method(VendorRespondentSession,"aggregate",async()=>[{_id:{allocationId:id,status:"complete"},count:10}]);
  const result=await vendorPortalService.getDashboardSummary(id,{dateFrom:"2026-12-01"});
  assert.equal(result.totalRevenueGenerated,20);
  assert.equal(result.totalPayoutDue,7);
});

test("dashboard aggregation failures propagate rather than becoming misleading successful zero totals", async () => {
  mock.method(vendorRepository,"findById",async()=>({_id:id}));
  mock.method(VendorSurveyAllocation,"countDocuments",async()=>0);
  mock.method(VendorSurveyAllocation,"aggregate",async()=>{throw new Error("database unavailable");});
  await assert.rejects(vendorPortalService.getDashboardSummary(id),/database unavailable/);
});
