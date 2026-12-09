import { Router } from "express";
import type { AppEnv } from "../../config/env.js";
import type { StructuredLogger } from "../../config/logger.js";
import { normalizePermissions } from "../../database/dialect.js";
import { createAuthenticateMiddleware, requirePermission } from "../../middlewares/auth.js";
import type { DbManager } from "../../types/index.js";
import { sendSuccess } from "../../utils/apiResponse.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

export function createRolesRouter(
  env: AppEnv,
  db: DbManager,
  logger: StructuredLogger,
): Router {
  const router = Router();
  const authenticate = createAuthenticateMiddleware(env, db);

  router.get(
    "/",
    authenticate,
    requirePermission(db, logger, "roles:read"),
    asyncHandler(async (_req, res) => {
      const rolesRes = await db.query<{
        id: string;
        name: string;
        description: string;
        is_system: boolean | number;
        permissions: string[] | string;
      }>(
        db.dialect === "mysql"
          ? `SELECT
               r.id,
               r.name,
               r.description,
               r.is_system,
               COALESCE(GROUP_CONCAT(p.\`key\` ORDER BY p.\`key\`), '') AS permissions
             FROM roles r
             LEFT JOIN role_permissions rp ON rp.role_id = r.id
             LEFT JOIN permissions p ON p.id = rp.permission_id
             GROUP BY r.id
             ORDER BY r.name ASC`
          : `SELECT
               r.id,
               r.name,
               r.description,
               r.is_system,
               COALESCE(
                 ARRAY_AGG(p.key ORDER BY p.key) FILTER (WHERE p.key IS NOT NULL),
                 ARRAY[]::varchar[]
               ) AS permissions
             FROM roles r
             LEFT JOIN role_permissions rp ON rp.role_id = r.id
             LEFT JOIN permissions p ON p.id = rp.permission_id
             GROUP BY r.id
             ORDER BY r.name ASC`,
      );
      sendSuccess(
        res,
        rolesRes.rows.map((r) => ({
          id: r.id,
          name: r.name,
          description: r.description,
          is_system: Boolean(r.is_system),
          permissions: normalizePermissions(r.permissions),
        })),
        "Roles retrieved",
      );
    }),
  );

  return router;
}
