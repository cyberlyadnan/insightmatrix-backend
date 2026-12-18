import Joi from "joi";
import { CONTACT_QUERY_LABELS, CONTACT_QUERY_SUBJECTS } from '../models/ContactQuery';

export const submitContactQuerySchema = Joi.object({
  body: Joi.object({
    name: Joi.string().min(2).max(120).required(),
    email: Joi.string().email().required(),
    subject: Joi.string().valid(...CONTACT_QUERY_SUBJECTS).required(),
    message: Joi.string().min(10).max(4000).required(),
    websiteUrl: Joi.string().allow("").max(200).optional()
  }).required(),
  params: Joi.object({}).required(),
  query: Joi.object({}).required()
});

export const submitFeasibilityQuerySchema = Joi.object({
  body: Joi.object({
    fullName: Joi.string().trim().min(2).max(140).required(),
    companyName: Joi.string().trim().min(2).max(200).required(),
    email: Joi.string().trim().email().required(),
    phone: Joi.string().trim().max(50).allow("").optional(),
    country: Joi.string().trim().min(2).max(120).required(),
    role: Joi.string().trim().max(120).allow("").optional(),
    servicesRequired: Joi.alternatives()
      .try(Joi.array().items(Joi.string().trim().max(120)).max(20), Joi.string().allow(""))
      .optional(),
    projectTitle: Joi.string().trim().max(240).allow("").optional(),
    targetCountries: Joi.string().trim().min(2).max(500).required(),
    targetAudience: Joi.string().trim().min(2).max(1000).required(),
    industry: Joi.string().trim().max(160).allow("").optional(),
    sampleSize: Joi.string().trim().max(80).allow("").optional(),
    loi: Joi.string().trim().max(80).allow("").optional(),
    incidenceRate: Joi.string().trim().max(80).allow("").optional(),
    expectedStartDate: Joi.string().trim().max(60).allow("").optional(),
    expectedCompletionDate: Joi.string().trim().max(60).allow("").optional(),
    additionalDetails: Joi.string().trim().min(5).max(8000).required(),
    websiteUrl: Joi.string().allow("").max(200).optional()
  }).required(),
  params: Joi.object({}).required(),
  query: Joi.object({}).required()
});

export const listContactQueriesSchema = Joi.object({
  body: Joi.object({}).optional(),
  params: Joi.object({}).required(),
  query: Joi.object({
    page: Joi.number().integer().min(1).default(1),
    pageSize: Joi.number().integer().min(1).max(2000).default(20),
    status: Joi.string().valid("pending", "in_progress", "resolved", "completed", "unread", "read"),
    subject: Joi.string(),
    starred: Joi.boolean(),
    archived: Joi.boolean(),
    label: Joi.string().valid(...CONTACT_QUERY_LABELS),
    search: Joi.string().allow("")
  }).required()
});

export const updateContactQueryStatusSchema = Joi.object({
  body: Joi.object({
    status: Joi.string().valid("pending", "in_progress", "resolved", "completed", "unread", "read").required()
  }).required(),
  params: Joi.object({ id: Joi.string().required() }).required(),
  query: Joi.object({}).required()
});

export const updateContactQuerySchema = Joi.object({
  body: Joi.object({
    starred: Joi.boolean(),
    archived: Joi.boolean(),
    labels: Joi.array().items(Joi.string().valid(...CONTACT_QUERY_LABELS)).max(10)
  })
    .min(1)
    .required(),
  params: Joi.object({ id: Joi.string().required() }).required(),
  query: Joi.object({}).required()
});

export const paramsIdSchema = Joi.object({
  body: Joi.object({}).optional(),
  params: Joi.object({ id: Joi.string().required() }).required(),
  query: Joi.object({}).required()
});
