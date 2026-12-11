import type { Request } from "express";

/**
 * Resolve real client IP behind Cloudflare / Nginx / Next.js proxy chains
 * without collapsing all users into localhost (127.0.0.1).
 */
export function getClientRateLimitKey(req: Request): string {
  const cfIp = req.headers["cf-connecting-ip"];
  if (typeof cfIp === "string" && cfIp.trim()) {
    return cfIp.trim();
  }

  const realIp = req.headers["x-real-ip"];
  if (typeof realIp === "string" && realIp.trim()) {
    return realIp.trim();
  }

  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.trim()) {
    const first = fwd.split(",")[0]?.trim();
    if (first) return first;
  } else if (Array.isArray(fwd) && fwd[0]) {
    const first = String(fwd[0]).split(",")[0]?.trim();
    if (first) return first;
  }

  return req.ip || req.socket?.remoteAddress || "unknown";
}
