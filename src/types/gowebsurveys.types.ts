export interface GoWebCountry {
  countrieName: string;
  countrieISOcode: string;
}

export interface GoWebLanguage {
  languageName?: string;
  languageCode?: string;
  languageCountryCode?: string;
  [key: string]: unknown;
}

export interface GoWebSurveyStatusDef {
  statusID: string;
  statusName: string;
}

export interface GoWebRedirectStatusDef {
  statusID: string;
  statusName: string;
}

export interface GoWebStudyTypeDef {
  studyTypeID: string;
  studyTypeTitle: string;
}

export interface GoWebDeviceTypeDef {
  deviceID?: string;
  deviceTypeID?: string;
  deviceName?: string;
  deviceType?: string;
  [key: string]: unknown;
}

export interface GoWebDefinitions {
  countries?: GoWebCountry[];
  languages?: GoWebLanguage[];
  SurveyStatus?: GoWebSurveyStatusDef[];
  RedirectStatus?: GoWebRedirectStatusDef[];
  StudyType?: GoWebStudyTypeDef[];
  DeviceType?: GoWebDeviceTypeDef[];
  [key: string]: unknown;
}

export interface GoWebProfileQuestion {
  profileQuestionKey: string;
  profileQuestionTitle: string;
}

export interface GoWebProfileAnswer {
  profileAnswerKey: string;
  profileQuestionAnswers: string;
}

export interface GoWebSurveySummary {
  surveyID: string;
  parentID?: string;
  clientID?: string;
  surveyCPI: string | number;
  surveyTargetCount: string | number;
  LOI: string | number;
  IR: string | number;
  countrieISOcode: string;
  languageCode?: string;
  languageCountryCode?: string;
  projectSupportedDevice?: string;
  studyType?: string;
  projectBrief?: string;
}

export interface GoWebTargetingOption {
  optionID?: number | string;
  profileAnswerKey?: string;
  OptionText?: string;
  min?: string | number;
  max?: string | number;
}

export type GoWebSurveyTargeting = Record<string, GoWebTargetingOption[]>;

export interface GoWebQuotaCondition {
  profileQuestionKey: string;
  profileAnswerKey?: string;
  OptionText?: string;
  min?: string | number;
  max?: string | number;
}

export interface GoWebQuotaCell {
  conditions: GoWebQuotaCondition[];
  remainingQuota: Array<string | number>;
}

export interface GoWebSurveyQuotaInfo {
  surveyID: string;
  surveyStatus: string | number;
  projectBrief?: string;
  surveyTargetCount?: string | number;
  allocatedQuota?: string | number;
  surveyCPI?: string | number;
  Quota?: Record<string, GoWebQuotaCell> | unknown[];
}

export interface GoWebRegisterInput {
  surveyID: number | string;
  SuccessLink: string;
  disQualifiedLink: string;
  TermLink: string;
  OverQuotaLink: string;
  useStaticLink?: 0 | 1;
}

export interface GoWebRegisterResultItem {
  surveyID: string | number;
  surveyStatus?: string;
  SurveyEntryUrl: string;
  surveyTargetCount?: string | number;
  surveyCPI?: string | number;
}

export interface GoWebReconcileItem {
  surveyID: number | string;
  pid: string;
  cpc: string | number;
  isRejected: number;
}

export interface GoWebReconcileResponse {
  TotalRecords: number;
  PONumber?: string;
  records: GoWebReconcileItem[];
}

export interface GoWebApiEnvelope {
  apiStatus?: number;
  version?: number;
  apiMessages?: string;
  apiServer?: string;
  [key: string]: unknown;
}
