import crypto from "node:crypto";
import { ApiError } from '../utils/ApiError';
import { logger } from '../config/logger';
import {
  getAuthenticatedMailbox,
  getMailFromAddress,
  getSenderDomain,
  isSmtpConfigured,
  mailTransporter
} from '../config/mailer';
import { ContactQuery } from '../models/ContactQuery';

type AttachmentBuffer = {
  filename: string;
  content: Buffer;
  contentType?: string;
};

function escapeHtml(str: string): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function notifySalesTeam(
  record: {
    name?: string;
    email?: string;
    subject?: string;
    message?: string;
    source?: string;
    feasibilityDetails?: Record<string, unknown> | null;
  },
  attachments: AttachmentBuffer[] = []
): Promise<void> {
  if (!isSmtpConfigured) {
    logger.info("SMTP not configured — skipping sales@insightmatrix.online notification", {
      source: record.source,
      email: record.email
    });
    return;
  }

  try {
    const recipient = "sales@insightmatrix.online";
    const mailbox = getAuthenticatedMailbox();
    const domain = getSenderDomain();
    const details = record.feasibilityDetails ?? {};
    const isFeasibility = record.source === "feasibility_request";
    const subjectLine = isFeasibility
      ? `[Project Feasibility] ${(details.companyName as string) || record.name || "New Enquiry"} — ${(details.projectTitle as string) || (details.targetCountries as string) || "Research Brief"}`
      : `[Website Enquiry] ${record.subject || "General"} — ${record.name || ""}`;

    const rows: Array<[string, string]> = isFeasibility
      ? [
          ["Full Name", String(record.name ?? "")],
          ["Company / Organization", String(details.companyName ?? "")],
          ["Business Email", String(record.email ?? "")],
          ["Contact Number", String(details.phone ?? "—")],
          ["Country", String(details.country ?? "")],
          ["Role / Designation", String(details.role ?? "—")],
          [
            "Services Required",
            Array.isArray(details.servicesRequired) && details.servicesRequired.length
              ? (details.servicesRequired as string[]).join(", ")
              : "—"
          ],
          ["Project Title", String(details.projectTitle ?? "—")],
          ["Target Countries", String(details.targetCountries ?? "")],
          ["Target Audience", String(details.targetAudience ?? "")],
          ["Industry", String(details.industry ?? "—")],
          ["Estimated Sample Size (N)", String(details.sampleSize ?? "—")],
          ["Interview Length (LOI)", String(details.loi ?? "—")],
          ["Incidence Rate (IR)", String(details.incidenceRate ?? "—")],
          ["Expected Start Date", String(details.expectedStartDate ?? "—")],
          ["Expected Completion Date", String(details.expectedCompletionDate ?? "—")]
        ]
      : [
          ["Name", String(record.name ?? "")],
          ["Email", String(record.email ?? "")],
          ["Subject", String(record.subject ?? "")]
        ];

    const text = [
      ...rows.map(([k, v]) => `${k}: ${v}`),
      "",
      isFeasibility ? "Additional Project Details:" : "Message:",
      String(record.message ?? "")
    ].join("\n");

    const htmlRows = rows
      .map(
        ([k, v]) =>
          `<tr><td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;font-weight:700;color:#374151;width:220px;">${escapeHtml(k)}</td><td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;color:#111827;">${escapeHtml(v)}</td></tr>`
      )
      .join("");

    const html = `
      <div style="font-family:Arial,sans-serif;max-width:680px;margin:0 auto;padding:24px;background:#f9fafb;">
        <div style="background:#ffffff;border-radius:16px;padding:24px;border:1px solid #e5e7eb;">
          <h2 style="margin:0 0 16px;color:#111827;">${
            isFeasibility ? "New Project Feasibility Request" : "New Website Contact Enquiry"
          }</h2>
          <table style="width:100%;border-collapse:collapse;font-size:14px;">${htmlRows}</table>
          <div style="margin-top:20px;padding:16px;background:#f3f4f6;border-radius:12px;">
            <div style="font-size:12px;font-weight:700;text-transform:uppercase;color:#6b7280;margin-bottom:6px;">
              ${isFeasibility ? "Additional Project Details" : "Message"}
            </div>
            <div style="white-space:pre-wrap;color:#111827;font-size:14px;line-height:1.6;">${escapeHtml(
              String(record.message ?? "")
            )}</div>
          </div>
        </div>
      </div>
    `;

    await mailTransporter.sendMail({
      from: getMailFromAddress(),
      envelope: { from: mailbox, to: recipient },
      to: recipient,
      replyTo: record.email || undefined,
      subject: subjectLine.slice(0, 240),
      text,
      html,
      attachments: attachments.map((a) => ({
        filename: a.filename,
        content: a.content,
        contentType: a.contentType
      })),
      messageId: `<${crypto.randomUUID()}@${domain}>`
    });
  } catch (err) {
    logger.warn("Failed to deliver enquiry notification email to sales@insightmatrix.online", {
      err: err instanceof Error ? err.message : String(err)
    });
  }
}

type ListParams = {
  status?: string;
  subject?: string;
  starred?: boolean;
  archived?: boolean;
  label?: string;
  search?: string;
  page?: number;
  pageSize?: number;
};

export const contactQueryService = {
  create: (payload: Record<string, unknown>) => ContactQuery.create(payload),
  list: async (params: ListParams) => {
    const page = Math.max(1, Number(params.page ?? 1));
    const pageSize = Math.min(2000, Math.max(1, Number(params.pageSize ?? 20)));
    const filter: Record<string, unknown> = {};
    if (params.status) filter.status = params.status;
    if (params.subject) filter.subject = params.subject;
    if (typeof params.starred === "boolean") filter.starred = params.starred;
    if (typeof params.archived === "boolean") {
      filter.archived = params.archived ? true : { $ne: true };
    }
    if (params.label) filter.labels = params.label;
    if (params.search) {
      filter.$or = [
        { name: { $regex: params.search, $options: "i" } },
        { email: { $regex: params.search, $options: "i" } },
        { message: { $regex: params.search, $options: "i" } }
      ];
    }

    const [items, total] = await Promise.all([
      ContactQuery.find(filter).sort({ createdAt: -1 }).skip((page - 1) * pageSize).limit(pageSize),
      ContactQuery.countDocuments(filter)
    ]);
    return {
      items,
      meta: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) }
    };
  },
  updateStatus: async (
    id: string,
    status: "pending" | "in_progress" | "resolved" | "completed" | "unread" | "read"
  ) => {
    const item = await ContactQuery.findByIdAndUpdate(id, { status }, { new: true });
    if (!item) throw new ApiError(404, "Query not found");
    return item;
  },
  updateById: async (
    id: string,
    payload: { starred?: boolean; archived?: boolean; labels?: string[] }
  ) => {
    const item = await ContactQuery.findByIdAndUpdate(id, payload, { new: true });
    if (!item) throw new ApiError(404, "Query not found");
    return item;
  },
  deleteById: async (id: string) => {
    const item = await ContactQuery.findByIdAndDelete(id);
    if (!item) throw new ApiError(404, "Query not found");
  }
};
