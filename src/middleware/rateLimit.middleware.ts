import rateLimit from "express-rate-limit";
import { env } from "../config/env";
import { getClientRateLimitKey } from "./rate-limit-key";

const effectiveMax = Math.max(Number(env.RATE_LIMIT_MAX) || 5000, 5000);

export const apiLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: effectiveMax,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: getClientRateLimitKey,
  validate: false,
  skip: (req) => req.path === "/health" || req.path.endsWith("/api/v1/health"),
  message: {
    success: false,
    message: "Too many requests, please wait a moment and try again."
  }
});

