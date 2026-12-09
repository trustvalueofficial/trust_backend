import { Router } from "express";
import type { AppEnv } from "../../config/env.js";
import type { StructuredLogger } from "../../config/logger.js";
import { createAuthenticateMiddleware, requirePermission } from "../../middlewares/auth.js";
import type { DbManager } from "../../types/index.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { createAuditController } from "./audit.controller.js";

export function createAuditRouter(
  env: AppEnv,
  db: DbManager,
  logger: StructuredLogger,
): Router {
  const router = Router();
  const controller = createAuditController(db);
  const authenticate = createAuthenticateMiddleware(env, db);

  router.get(
    "/",
    authenticate,
    requirePermission(db, logger, "audit:read"),
    asyncHandler(controller.list),
  );

  return router;
}
