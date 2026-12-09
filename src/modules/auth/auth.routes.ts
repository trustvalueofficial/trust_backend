import { Router } from "express";
import type { AppEnv } from "../../config/env.js";
import type { StructuredLogger } from "../../config/logger.js";
import {
  createAuthenticateMiddleware,
  requireCsrfForCookieAuth,
} from "../../middlewares/auth.js";
import { createAuthRateLimiter } from "../../middlewares/rateLimit.js";
import type { DbManager } from "../../types/index.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { createAuthController } from "./auth.controller.js";

export function createAuthRouter(
  env: AppEnv,
  db: DbManager,
  logger: StructuredLogger,
): Router {
  const router = Router();
  const controller = createAuthController(env, db, logger);
  const authenticate = createAuthenticateMiddleware(env, db);
  const authRateLimiter = createAuthRateLimiter(env);

  router.post("/login", authRateLimiter, asyncHandler(controller.login));
  router.post(
    "/refresh",
    authRateLimiter,
    requireCsrfForCookieAuth,
    asyncHandler(controller.refresh),
  );
  router.post("/logout", requireCsrfForCookieAuth, asyncHandler(controller.logout));
  router.post(
    "/logout-all",
    authenticate,
    requireCsrfForCookieAuth,
    asyncHandler(controller.logoutAll),
  );
  router.get("/me", authenticate, controller.me);

  return router;
}
