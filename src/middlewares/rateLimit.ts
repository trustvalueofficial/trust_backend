import rateLimit from "express-rate-limit";
import type { AppEnv } from "../config/env.js";

export function createApiRateLimiter(env: AppEnv) {
  return rateLimit({
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    limit: env.RATE_LIMIT_MAX_REQUESTS,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    handler(req, res) {
      res.status(429).json({
        success: false,
        message: "Too many requests, please retry later",
        code: "RATE_LIMITED",
        requestId: req.requestId,
      });
    },
  });
}

export function createAuthRateLimiter(env: AppEnv) {
  return rateLimit({
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    limit: env.AUTH_RATE_LIMIT_MAX_REQUESTS,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    handler(req, res) {
      res.status(429).json({
        success: false,
        message: "Too many authentication attempts, please retry later",
        code: "AUTH_RATE_LIMITED",
        requestId: req.requestId,
      });
    },
  });
}
