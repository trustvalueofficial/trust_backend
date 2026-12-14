import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Router } from "express";
import type { AppEnv } from "../config/env.js";
import type { StructuredLogger } from "../config/logger.js";
import { createApiRateLimiter } from "../middlewares/rateLimit.js";
import { createAuditRouter } from "../modules/audit/audit.routes.js";
import { createAuthRouter } from "../modules/auth/auth.routes.js";
import { createCmsContentRouter } from "../modules/content/content.routes.js";
import { createPublicRouter } from "../modules/public/public.routes.js";
import { createRolesRouter } from "../modules/roles/roles.routes.js";
import {
  createTrustScoreCmsRouter,
  createTrustScorePublicRouter,
  createTrustScoreUserRouter,
} from "../modules/trust-score/trustScore.routes.js";
import { createUsersRouter } from "../modules/users/users.routes.js";
import type { DbManager } from "../types/index.js";
import { sendSuccess } from "../utils/apiResponse.js";

export function createV1Router(
  env: AppEnv,
  db: DbManager,
  logger: StructuredLogger,
): Router {
  const router = Router();

  router.use(createApiRateLimiter(env));

  router.get("/", (_req, res) => {
    sendSuccess(
      res,
      {
        service: "trustvalue-api",
        version: "v1",
      },
      "TrustValue API v1 is operational",
    );
  });

  if (env.NODE_ENV !== "production") {
    router.get("/openapi.json", (_req, res) => {
      const specPath = path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        "../../docs/openapi.json",
      );
      const raw = fs.readFileSync(specPath, "utf8");
      res.type("application/json").send(raw);
    });
  }

  router.use("/auth", createAuthRouter(env, db, logger));
  router.use("/public/trust-score", createTrustScorePublicRouter(env, db, logger));
  router.use("/public", createPublicRouter(db));
  router.use("/trust-score", createTrustScoreUserRouter(env, db, logger));
  router.use("/cms/trust-score", createTrustScoreCmsRouter(env, db, logger));
  router.use("/cms", createCmsContentRouter(env, db, logger));
  router.use("/cms/users", createUsersRouter(env, db, logger));
  router.use("/cms/roles", createRolesRouter(env, db, logger));
  router.use("/cms/audit-logs", createAuditRouter(env, db, logger));

  return router;
}
