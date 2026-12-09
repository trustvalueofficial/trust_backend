import { Router } from "express";
import type { AppEnv } from "../../config/env.js";
import type { StructuredLogger } from "../../config/logger.js";
import {
  createAuthenticateMiddleware,
  requireCsrfForCookieAuth,
  requirePermission,
} from "../../middlewares/auth.js";
import type { DbManager } from "../../types/index.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { createUsersController } from "./users.controller.js";

export function createUsersRouter(
  env: AppEnv,
  db: DbManager,
  logger: StructuredLogger,
): Router {
  const router = Router();
  const controller = createUsersController(db);
  const authenticate = createAuthenticateMiddleware(env, db);

  router.use(authenticate, requireCsrfForCookieAuth);

  router.get(
    "/",
    requirePermission(db, logger, "users:read"),
    asyncHandler(controller.list),
  );
  router.post(
    "/",
    requirePermission(db, logger, "users:write"),
    asyncHandler(controller.create),
  );
  router.patch(
    "/:id/role",
    requirePermission(db, logger, "users:write"),
    asyncHandler(controller.updateRole),
  );
  router.patch(
    "/:id/status",
    requirePermission(db, logger, "users:write"),
    asyncHandler(controller.updateStatus),
  );

  return router;
}
