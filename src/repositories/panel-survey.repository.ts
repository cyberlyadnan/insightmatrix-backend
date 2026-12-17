import type { FilterQuery } from "mongoose";
import { PanelSurvey } from '../models/PanelSurvey';

export type PanelSurveyFilter = FilterQuery<typeof PanelSurvey>;

const LIST_DEFAULT_PROJECTION =
  "-notes -dynamicQuotaGroups -targetProfessions -targetIndustries -targetCompanySizes";

const LIST_SUMMARY_PROJECTION =
  "surveyName publicSurveyName surveyCode externalSurveyId supplierProjectPid providerId surveyStatus surveyAudience targetCountries incidenceRate estimatedLOI payoutToUser revenuePerComplete companyBillingAmount totalQuota remainingQuota createdAt";

export const panelSurveyRepository = {
  create: async (payload: Record<string, unknown>) => {
    const doc = await PanelSurvey.create(payload);
    return PanelSurvey.findById(doc._id)
      .populate("providerId", "companyName companyCode")
      .exec();
  },
  findById: (id: string) => PanelSurvey.findById(id),
  findByIdPopulated: (id: string) =>
    PanelSurvey.findById(id).populate("providerId", "companyName companyCode"),
  updateById: async (id: string, payload: Record<string, unknown>) => {
    const updated = await PanelSurvey.findByIdAndUpdate(id, payload, {
      new: true,
      runValidators: true
    });
    if (!updated) return null;
    return PanelSurvey.findById(updated._id)
      .populate("providerId", "companyName companyCode")
      .exec();
  },
  deleteById: (id: string) => PanelSurvey.findByIdAndDelete(id),
  count: (filter: PanelSurveyFilter) =>
    Object.keys(filter).length === 0
      ? PanelSurvey.estimatedDocumentCount()
      : PanelSurvey.countDocuments(filter),
  findPaged: (
    filter: PanelSurveyFilter,
    sort: Record<string, 1 | -1>,
    skip: number,
    limit: number,
    options?: { summary?: boolean }
  ) =>
    PanelSurvey.find(filter)
      .select(options?.summary ? LIST_SUMMARY_PROJECTION : LIST_DEFAULT_PROJECTION)
      .populate("providerId", "companyName companyCode")
      .sort(sort)
      .skip(skip)
      .limit(limit)
      .lean()
};
