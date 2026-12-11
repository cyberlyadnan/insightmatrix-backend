import rateLimit from "express-rate-limit";
import { getClientRateLimitKey } from "./rate-limit-key";

/** Supplier redirects may burst; still bounded for abuse protection */
export const publicRoutingCallbackLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: getClientRateLimitKey,
  validate: false,
  message: { success: false, message: "Too many requests, try again shortly" }
});
