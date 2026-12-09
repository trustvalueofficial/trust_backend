import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import type { AppEnv } from "./config/env.js";
import type { StructuredLogger } from "./config/logger.js";
import { createErrorHandler, notFoundHandler } from "./middlewares/errorHandler.js";
import { createOverloadProtectionMiddleware } from "./middlewares/overloadProtection.js";
import { requestIdMiddleware } from "./middlewares/requestId.js";
import { createRequestLogger } from "./middlewares/requestLogger.js";
import { createHealthRouter } from "./modules/health/health.routes.js";
import { createV1Router } from "./routes/v1.js";
import type { DbManager } from "./types/index.js";
import { AppError } from "./utils/AppError.js";

export interface AppDependencies {
  env: AppEnv;
  db: DbManager;
  logger: StructuredLogger;
  getIsShuttingDown?: () => boolean;
}

export function createApp({
  env,
  db,
  logger,
  getIsShuttingDown = () => false,
}: AppDependencies): Express {
  const app = express();

  app.disable("x-powered-by");
  if (env.TRUST_PROXY) {
    app.set("trust proxy", 1);
  }

  app.use(requestIdMiddleware);
  app.use(createRequestLogger(logger));
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      hsts: env.NODE_ENV === "production",
    }),
  );

  const allowedOrigins = new Set(env.CORS_ALLOWED_ORIGINS);
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || allowedOrigins.has(origin)) {
          callback(null, true);
          return;
        }
        callback(AppError.forbidden("Origin not allowed by CORS policy", "CORS_FORBIDDEN"));
      },
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "X-Request-Id", "X-CSRF-Token"],
      exposedHeaders: ["X-Request-Id"],
      maxAge: 600,
    }),
  );

  app.use(express.json({ limit: "100kb" }));
  app.use(express.urlencoded({ extended: false, limit: "50kb" }));
  app.use(cookieParser());

  // Health endpoints (outside rate limiters for Cloud Run probes)
  app.use("/health", createHealthRouter(db, getIsShuttingDown));

  // Overload shedding before heavy route work
  app.use(createOverloadProtectionMiddleware(db, env.DB_POOL_MAX));

  // Versioned REST API
  app.use("/api/v1", createV1Router(env, db, logger));

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger, env.NODE_ENV === "production"));

  return app;
}
