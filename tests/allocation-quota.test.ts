import assert from "node:assert/strict";
import { afterEach, test, mock } from "node:test";
import { PanelSurvey } from "../src/models/PanelSurvey";
import { vendorAllocationRepository } from "../src/repositories/vendor-allocation.repository";
import { validateAllocationQuotaAgainstSurvey } from "../src/services/vendor-allocation/allocation-quota.service";

const surveyId = "507f1f77bcf86cd799439011";

function surveyWithRemaining(remainingQuota: number) {
  mock.method(PanelSurvey, "findById", () => ({
    select: () => ({ lean: async () => ({ remainingQuota }) })
  }));
}

afterEach(() => mock.restoreAll());

test("another vendor can receive all 133 places even when 133 are already allocated", async () => {
  surveyWithRemaining(133);
  const sum = mock.method(vendorAllocationRepository, "sumAllocatedQuotaForSurvey", async () => 133);
  await validateAllocationQuotaAgainstSurvey(surveyId, 133);
  assert.equal(sum.mock.callCount(), 0);
});

test("each selected survey accepts its own full quota of 30 or 230", async () => {
  for (const remaining of [30, 230]) {
    mock.restoreAll();
    surveyWithRemaining(remaining);
    assert.deepEqual(await validateAllocationQuotaAgainstSurvey(surveyId, remaining), {
      surveyRemainingQuota: remaining
    });
  }
});

test("requests above remaining quota and exhausted surveys are rejected", async () => {
  surveyWithRemaining(133);
  await assert.rejects(validateAllocationQuotaAgainstSurvey(surveyId, 134), /exceeds survey remaining quota/);
  mock.restoreAll();
  surveyWithRemaining(0);
  await assert.rejects(validateAllocationQuotaAgainstSurvey(surveyId, 1), /exceeds survey remaining quota/);
});

test("editing compares outstanding completes, without counting completed responses twice", async () => {
  surveyWithRemaining(103);
  await validateAllocationQuotaAgainstSurvey(surveyId, 133, 30);
  await assert.rejects(validateAllocationQuotaAgainstSurvey(surveyId, 134, 30), /exceeds survey remaining quota/);
  await assert.rejects(validateAllocationQuotaAgainstSurvey(surveyId, 29, 30), /less than completed/);
});

test("invalid quota and survey IDs are rejected", async () => {
  for (const quota of [0, -1, 1.5, NaN, Infinity]) {
    await assert.rejects(validateAllocationQuotaAgainstSurvey(surveyId, quota), /at least 1/);
  }
  await assert.rejects(validateAllocationQuotaAgainstSurvey("invalid", 30), /Invalid panel survey id/);
});
