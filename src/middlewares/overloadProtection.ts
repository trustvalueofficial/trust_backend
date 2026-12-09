import type { NextFunction, Request, Response } from "express";
import type { DbManager } from "../types/index.js";

export function createOverloadProtectionMiddleware(db: DbManager, poolMax: number) {
  const maxWaitingQueue = Math.max(10, poolMax * 3);

  return (req: Request, res: Response, next: NextFunction): void => {
    // Never shed health checks so Cloud Run probes can still report status accurately
    if (req.path.startsWith("/health")) {
      next();
      return;
    }

    const { waitingCount } = db.stats();
    if (waitingCount >= maxWaitingQueue) {
      res.setHeader("Retry-After", "5");
      res.status(503).json({
        success: false,
        message: "Server is experiencing high load, please retry shortly",
        code: "SERVER_OVERLOADED",
        requestId: req.requestId,
      });
      return;
    }

    next();
  };
}
