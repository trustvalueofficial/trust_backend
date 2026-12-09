import type { NextFunction, Request, Response } from "express";
import type { StructuredLogger } from "../config/logger.js";

export function createRequestLogger(logger: StructuredLogger) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const startedAt = performance.now();

    res.on("finish", () => {
      // Skip noisy liveness probe logs unless failing
      if (req.path === "/health/live" && res.statusCode < 400) {
        return;
      }
      const latencyMs = Math.round(performance.now() - startedAt);
      const level = res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info";
      logger[level]("HTTP request completed", {
        requestId: req.requestId,
        httpRequest: {
          requestMethod: req.method,
          requestUrl: req.originalUrl,
          status: res.statusCode,
          remoteIp: req.ip,
          latency: `${(latencyMs / 1000).toFixed(3)}s`,
        },
        latencyMs,
      });
    });

    next();
  };
}
