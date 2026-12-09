import type { NextFunction, Request, Response } from "express";
import type { AppEnv } from "../config/env.js";
import type { StructuredLogger } from "../config/logger.js";
import { normalizePermissions } from "../database/dialect.js";
import { extractRequestContext, recordAuditSafe } from "../modules/audit/audit.service.js";
import type { AuthenticatedUser, DbManager, RoleName, UserStatus } from "../types/index.js";
import { AppError } from "../utils/AppError.js";
import { safeTimingEqual, verifyAccessToken } from "../utils/security.js";

export const ACCESS_COOKIE_NAME = "tv_access_token";
export const REFRESH_COOKIE_NAME = "tv_refresh_token";
export const CSRF_COOKIE_NAME = "tv_csrf_token";

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      authMethod?: "bearer" | "cookie";
    }
  }
}

interface AuthUserRow {
  id: string;
  email: string;
  full_name: string;
  status: UserStatus;
  role_name: RoleName;
  permissions: string[];
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function requireCsrfForCookieAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  if (!MUTATING_METHODS.has(req.method)) {
    next();
    return;
  }

  // Only enforce double-submit CSRF when authenticating via cookies (not Bearer header)
  const hasBearer = Boolean(req.header("authorization")?.startsWith("Bearer "));
  if (hasBearer) {
    next();
    return;
  }

  const hasAuthCookie = Boolean(
    req.cookies?.[ACCESS_COOKIE_NAME] || req.cookies?.[REFRESH_COOKIE_NAME],
  );
  if (!hasAuthCookie) {
    next();
    return;
  }

  const csrfCookie = req.cookies?.[CSRF_COOKIE_NAME];
  const csrfHeader = req.header("x-csrf-token");

  if (
    typeof csrfCookie !== "string" ||
    typeof csrfHeader !== "string" ||
    csrfCookie.length === 0 ||
    !safeTimingEqual(csrfCookie, csrfHeader)
  ) {
    next(AppError.forbidden("Invalid or missing CSRF token", "CSRF_VALIDATION_FAILED"));
    return;
  }

  next();
}

export function createAuthenticateMiddleware(env: AppEnv, db: DbManager) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const authHeader = req.header("authorization");
      let token: string | undefined;
      let method: "bearer" | "cookie" | undefined;

      if (authHeader && authHeader.startsWith("Bearer ")) {
        token = authHeader.slice(7).trim();
        method = "bearer";
      } else if (typeof req.cookies?.[ACCESS_COOKIE_NAME] === "string") {
        token = req.cookies[ACCESS_COOKIE_NAME];
        method = "cookie";
      }

      if (!token || !method) {
        next(AppError.unauthorized("Authentication token is required", "AUTH_TOKEN_MISSING"));
        return;
      }

      let claims;
      try {
        claims = verifyAccessToken(token, env);
      } catch {
        next(AppError.unauthorized("Invalid or expired access token", "AUTH_TOKEN_INVALID"));
        return;
      }

      const result = await db.query<AuthUserRow>(
        db.dialect === "mysql"
          ? `SELECT
               u.id,
               u.email,
               u.full_name,
               u.status,
               r.name AS role_name,
               COALESCE(GROUP_CONCAT(p.\`key\`), '') AS permissions
             FROM users u
             INNER JOIN roles r ON r.id = u.role_id
             LEFT JOIN role_permissions rp ON rp.role_id = r.id
             LEFT JOIN permissions p ON p.id = rp.permission_id
             WHERE u.id = ?
             GROUP BY u.id, r.name`
          : `SELECT
               u.id,
               u.email,
               u.full_name,
               u.status,
               r.name AS role_name,
               COALESCE(
                 ARRAY_AGG(p.key) FILTER (WHERE p.key IS NOT NULL),
                 ARRAY[]::varchar[]
               ) AS permissions
             FROM users u
             INNER JOIN roles r ON r.id = u.role_id
             LEFT JOIN role_permissions rp ON rp.role_id = r.id
             LEFT JOIN permissions p ON p.id = rp.permission_id
             WHERE u.id = $1
             GROUP BY u.id, r.name`,
        [claims.sub],
      );

      const user = result.rows[0];
      if (!user || user.status !== "active") {
        next(AppError.unauthorized("Account is inactive or unavailable", "ACCOUNT_INACTIVE"));
        return;
      }

      req.user = {
        id: user.id,
        email: user.email,
        fullName: user.full_name,
        role: user.role_name,
        permissions: normalizePermissions(user.permissions),
        tokenId: claims.jti,
      };
      req.authMethod = method;
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requirePermission(
  db: DbManager,
  logger: StructuredLogger,
  ...requiredPermissions: string[]
) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const user = req.user;
    if (!user) {
      next(AppError.unauthorized());
      return;
    }

    const granted = new Set(user.permissions);
    const missing = requiredPermissions.filter((perm) => !granted.has(perm));

    if (missing.length > 0) {
      void recordAuditSafe(db, logger, {
        actorUserId: user.id,
        action: "authz.permission_denied",
        resourceType: "endpoint",
        resourceId: `${req.method} ${req.baseUrl}${req.path}`,
        status: "denied",
        ...extractRequestContext(req),
        metadata: {
          role: user.role,
          requiredPermissions,
          missingPermissions: missing,
        },
      });
      next(AppError.forbidden("You do not have permission to perform this action"));
      return;
    }

    next();
  };
}

export function requireRole(
  db: DbManager,
  logger: StructuredLogger,
  ...allowedRoles: RoleName[]
) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const user = req.user;
    if (!user) {
      next(AppError.unauthorized());
      return;
    }

    if (!allowedRoles.includes(user.role)) {
      void recordAuditSafe(db, logger, {
        actorUserId: user.id,
        action: "authz.role_denied",
        resourceType: "endpoint",
        resourceId: `${req.method} ${req.baseUrl}${req.path}`,
        status: "denied",
        ...extractRequestContext(req),
        metadata: { role: user.role, allowedRoles },
      });
      next(AppError.forbidden("Role is not authorized for this resource"));
      return;
    }

    next();
  };
}
