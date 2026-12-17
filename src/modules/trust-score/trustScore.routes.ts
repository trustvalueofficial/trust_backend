import { Router } from "express";
import type { AppEnv } from "../../config/env.js";
import type { StructuredLogger } from "../../config/logger.js";
import {
  createAuthenticateMiddleware,
  requireCsrfForCookieAuth,
  requirePermission,
} from "../../middlewares/auth.js";
import { createAuthRateLimiter } from "../../middlewares/rateLimit.js";
import type { DbManager } from "../../types/index.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { createTrustScoreController } from "./trustScore.controller.js";

export function createTrustScorePublicRouter(
  env: AppEnv,
  db: DbManager,
  logger: StructuredLogger,
): Router {
  const router = Router();
  const controller = createTrustScoreController(env, db, logger);

  router.get("/", asyncHandler(controller.listPublic));
  router.get("/:slug", asyncHandler(controller.getPublicBySlug));
  router.post("/reviews", createAuthRateLimiter(env), asyncHandler(controller.submitReview));

  return router;
}

export function createTrustScoreUserRouter(
  env: AppEnv,
  db: DbManager,
  logger: StructuredLogger,
): Router {
  const router = Router();
  const authenticate = createAuthenticateMiddleware(env, db);
  const controller = createTrustScoreController(env, db, logger);

  router.post("/reviews", authenticate, requireCsrfForCookieAuth, asyncHandler(controller.submitReview));

  return router;
}

export function createTrustScoreCmsRouter(
  env: AppEnv,
  db: DbManager,
  logger: StructuredLogger,
): Router {
  const router = Router();
  const authenticate = createAuthenticateMiddleware(env, db);
  const controller = createTrustScoreController(env, db, logger);

  router.use(authenticate);
  router.use(requireCsrfForCookieAuth);

  router.post(
    "/entities",
    requirePermission(db, logger, "content:write"),
    asyncHandler(controller.upsertEntity),
  );
  router.post(
    "/entities/:slug/collect",
    requirePermission(db, logger, "content:write"),
    asyncHandler(controller.collectSources),
  );
  router.post(
    "/entities/:slug/recompute",
    requirePermission(db, logger, "content:write"),
    asyncHandler(controller.recomputeScore),
  );

  router.get(
    "/sources",
    requirePermission(db, logger, "content:read"),
    asyncHandler(controller.listSources),
  );
  router.patch(
    "/sources/:sourceId",
    requirePermission(db, logger, "settings:manage"),
    asyncHandler(controller.updateSource),
  );

  router.get(
    "/audit-queue",
    requirePermission(db, logger, "content:moderate"),
    asyncHandler(controller.auditQueue),
  );
  router.post(
    "/audit-queue/:reviewId/label",
    requirePermission(db, logger, "content:moderate"),
    asyncHandler(controller.labelReview),
  );
  router.post(
    "/calibrate/run",
    requirePermission(db, logger, "content:moderate"),
    asyncHandler(controller.runCalibration),
  );

  return router;
}
