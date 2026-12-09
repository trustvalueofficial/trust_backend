import { Router } from "express";
import type { DbManager } from "../../types/index.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { createHealthController } from "./health.controller.js";

export function createHealthRouter(db: DbManager, getIsShuttingDown: () => boolean): Router {
  const router = Router();
  const controller = createHealthController(db, getIsShuttingDown);

  router.get("/live", controller.liveness);
  router.get("/ready", asyncHandler(controller.readiness));

  return router;
}
