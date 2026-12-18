import { asyncHandler } from '../utils/asyncHandler';
import { sendResponse } from '../utils/ApiResponse';
import { ApiError } from '../utils/ApiError';
import { contactQueryService, notifySalesTeam } from '../services/contact-query.service';
import { toContactQueryDto } from '../utils/contact-query.dto';
import { CONTACT_QUERY_SUBJECTS } from '../models/ContactQuery';
import { hasValidCloudinaryConfig, uploadToCloudinary } from '../services/upload.service';
import { cloudinary } from '../config/cloudinary';
import { env } from '../config/env';

function parseServicesList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean).slice(0, 20);
  }
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item).trim()).filter(Boolean).slice(0, 20);
      }
    } catch {
      return raw
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 20);
    }
  }
  return [];
}

async function uploadDocumentRaw(buffer: Buffer, fileName: string): Promise<string> {
  if (!hasValidCloudinaryConfig()) return "";
  return new Promise((resolve) => {
    const folder = `${env.CLOUDINARY_FOLDER || "insightmatrix"}/feasibility-briefs`;
    const stream = cloudinary.uploader.upload_stream(
      { folder, resource_type: "auto", public_id: `${Date.now()}-${fileName.replace(/[^a-zA-Z0-9._-]/g, "_")}` },
      (err, result) => {
        if (err || !result) {
          resolve("");
          return;
        }
        resolve(String(result.secure_url || result.url || ""));
      }
    );
    stream.end(buffer);
  });
}

export const submitContactQuery = asyncHandler(async (req, res) => {
  if (req.body?.websiteUrl && String(req.body.websiteUrl).trim()) {
    throw new ApiError(400, "Invalid submission");
  }
  const { websiteUrl: _honeypot, ...cleanBody } = req.body ?? {};
  void _honeypot;

  const created = await contactQueryService.create({
    ...cleanBody,
    source: "contact_page",
    metadata: {
      ip: req.ip ?? null,
      userAgent: req.headers["user-agent"] ?? null
    }
  });

  void notifySalesTeam(created.toObject());

  sendResponse(res, { statusCode: 201, message: "Query submitted", data: toContactQueryDto(created) });
});

export const submitFeasibilityQuery = asyncHandler(async (req, res) => {
  const body = req.body ?? {};
  if (body.websiteUrl && String(body.websiteUrl).trim()) {
    throw new ApiError(400, "Invalid submission");
  }

  const uploadedFiles = Array.isArray(req.files)
    ? (req.files as Express.Multer.File[])
    : [];

  const attachmentsMeta = await Promise.all(
    uploadedFiles.slice(0, 5).map(async (f) => {
      const url = await uploadDocumentRaw(f.buffer, f.originalname).catch(() => "");
      return {
        fileName: f.originalname,
        mimeType: f.mimetype,
        size: f.size,
        url
      };
    })
  );

  // Also ensure unused import is satisfied safely if needed
  void uploadToCloudinary;

  const servicesRequired = parseServicesList(body.servicesRequired);
  const summaryLines = [
    `Company: ${body.companyName}`,
    `Country: ${body.country}`,
    body.phone ? `Phone: ${body.phone}` : "",
    body.role ? `Role: ${body.role}` : "",
    servicesRequired.length ? `Services: ${servicesRequired.join(", ")}` : "",
    body.projectTitle ? `Project Title: ${body.projectTitle}` : "",
    `Target Countries: ${body.targetCountries}`,
    `Target Audience: ${body.targetAudience}`,
    body.industry ? `Industry: ${body.industry}` : "",
    body.sampleSize ? `Sample Size (N): ${body.sampleSize}` : "",
    body.loi ? `LOI: ${body.loi}` : "",
    body.incidenceRate ? `IR: ${body.incidenceRate}` : "",
    body.expectedStartDate ? `Expected Start: ${body.expectedStartDate}` : "",
    body.expectedCompletionDate ? `Expected Completion: ${body.expectedCompletionDate}` : "",
    attachmentsMeta.length
      ? `Attachments: ${attachmentsMeta.map((a) => a.fileName).join(", ")}`
      : "",
    "",
    "Additional Project Details:",
    String(body.additionalDetails ?? "")
  ]
    .filter((line, idx, arr) => line !== "" || (arr[idx - 1] ?? "") !== "")
    .join("\n");

  const created = await contactQueryService.create({
    name: String(body.fullName).trim(),
    email: String(body.email).trim(),
    subject: "Project Feasibility",
    message: summaryLines,
    labels: ["Sales", "Priority"],
    source: "feasibility_request",
    feasibilityDetails: {
      companyName: String(body.companyName ?? "").trim(),
      phone: String(body.phone ?? "").trim(),
      country: String(body.country ?? "").trim(),
      role: String(body.role ?? "").trim(),
      servicesRequired,
      projectTitle: String(body.projectTitle ?? "").trim(),
      targetCountries: String(body.targetCountries ?? "").trim(),
      targetAudience: String(body.targetAudience ?? "").trim(),
      industry: String(body.industry ?? "").trim(),
      sampleSize: String(body.sampleSize ?? "").trim(),
      loi: String(body.loi ?? "").trim(),
      incidenceRate: String(body.incidenceRate ?? "").trim(),
      expectedStartDate: String(body.expectedStartDate ?? "").trim(),
      expectedCompletionDate: String(body.expectedCompletionDate ?? "").trim(),
      attachments: attachmentsMeta
    },
    metadata: {
      ip: req.ip ?? null,
      userAgent: req.headers["user-agent"] ?? null
    }
  });

  void notifySalesTeam(
    created.toObject(),
    uploadedFiles.slice(0, 5).map((f) => ({
      filename: f.originalname,
      content: f.buffer,
      contentType: f.mimetype
    }))
  );

  sendResponse(res, {
    statusCode: 201,
    message: "Project feasibility request submitted successfully",
    data: toContactQueryDto(created)
  });
});

export const listContactQueries = asyncHandler(async (req, res) => {
  const result = await contactQueryService.list(req.validatedQuery ?? req.query);
  sendResponse(res, { data: result.items.map((item) => toContactQueryDto(item)), meta: result.meta });
});

export const updateContactQueryStatus = asyncHandler(async (req, res) => {
  const updated = await contactQueryService.updateStatus(req.params.id, req.body.status);
  sendResponse(res, { message: "Query status updated", data: toContactQueryDto(updated) });
});

export const updateContactQuery = asyncHandler(async (req, res) => {
  const updated = await contactQueryService.updateById(req.params.id, req.body);
  sendResponse(res, { message: "Query updated", data: toContactQueryDto(updated) });
});

export const deleteContactQuery = asyncHandler(async (req, res) => {
  await contactQueryService.deleteById(req.params.id);
  sendResponse(res, { message: "Query deleted" });
});

export const listContactSubjects = asyncHandler(async (_req, res) => {
  sendResponse(res, { data: CONTACT_QUERY_SUBJECTS });
});
