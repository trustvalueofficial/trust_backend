import type { Request, Response } from "express";
import type { DbManager } from "../../types/index.js";
import { sendSuccess } from "../../utils/apiResponse.js";

export function createHealthController(db: DbManager, getIsShuttingDown: () => boolean) {
  let lastCheckAt = 0;
  let lastResult: { ok: boolean; latencyMs: number } = { ok: true, latencyMs: 0 };
  const CACHE_TTL_MS = 2000;

  return {
    liveness(_req: Request, res: Response): void {
      if (getIsShuttingDown()) {
        res.status(503).json({
          success: false,
          message: "Server is shutting down",
          code: "SHUTTING_DOWN",
        });
        return;
      }
      sendSuccess(
        res,
        {
          status: "alive",
          uptimeSeconds: Math.floor(process.uptime()),
        },
        "Service is alive",
      );
    },

    async readiness(_req: Request, res: Response): Promise<void> {
      if (getIsShuttingDown()) {
        res.status(503).json({
          success: false,
          message: "Server is shutting down",
          code: "SHUTTING_DOWN",
        });
        return;
      }

      const now = Date.now();
      if (now - lastCheckAt > CACHE_TTL_MS) {
        lastResult = await db.ping(2000);
        lastCheckAt = now;
      }

      const pool = db.stats();
      if (!lastResult.ok) {
        res.status(503).json({
          success: false,
          message: "Database dependency is unavailable",
          code: "DEPENDENCY_UNAVAILABLE",
          data: {
            database: "down",
            latencyMs: lastResult.latencyMs,
            pool,
          },
        });
        return;
      }

      sendSuccess(
        res,
        {
          status: "ready",
          database: "up",
          latencyMs: lastResult.latencyMs,
          pool,
        },
        "Service is ready",
      );
    },
  };
}
