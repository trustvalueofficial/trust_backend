import { randomUUID } from "node:crypto";
import type { AppEnv } from "../../config/env.js";
import type { StructuredLogger } from "../../config/logger.js";
import type { AuthenticatedUser, DbManager } from "../../types/index.js";
import { AppError } from "../../utils/AppError.js";
import {
  generateOpaqueToken,
  sha256Hex,
  signAccessToken,
  verifyDummyPassword,
  verifyPassword,
} from "../../utils/security.js";
import { insertAuditLog } from "../audit/audit.repository.js";
import { recordAuditSafe } from "../audit/audit.service.js";
import {
  findRefreshTokenByHash,
  findUserByEmailWithPermissions,
  findUserByIdWithPermissions,
  insertRefreshToken,
  markRefreshTokenRotated,
  revokeAllUserRefreshTokens,
  revokeRefreshTokenFamily,
  updateLastLogin,
} from "./auth.repository.js";

export interface RequestMeta {
  requestId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface AuthSessionResult {
  user: AuthenticatedUser;
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
}

export function createAuthService(env: AppEnv, db: DbManager, logger: StructuredLogger) {
  function refreshExpiryDate(): Date {
    return new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
  }

  return {
    async login(
      email: string,
      password: string,
      meta: RequestMeta,
    ): Promise<AuthSessionResult> {
      const user = await findUserByEmailWithPermissions(db, email);

      if (!user) {
        await verifyDummyPassword(password);
        await recordAuditSafe(db, logger, {
          action: "auth.login_failed",
          resourceType: "auth",
          status: "failure",
          ...meta,
          metadata: { reason: "unknown_email" },
        });
        throw AppError.unauthorized("Invalid email or password", "INVALID_CREDENTIALS");
      }

      const valid = await verifyPassword(user.password_hash, password);
      if (!valid) {
        await recordAuditSafe(db, logger, {
          actorUserId: user.id,
          action: "auth.login_failed",
          resourceType: "auth",
          resourceId: user.id,
          status: "failure",
          ...meta,
          metadata: { reason: "invalid_password" },
        });
        throw AppError.unauthorized("Invalid email or password", "INVALID_CREDENTIALS");
      }

      if (user.status !== "active") {
        await recordAuditSafe(db, logger, {
          actorUserId: user.id,
          action: "auth.login_blocked",
          resourceType: "auth",
          resourceId: user.id,
          status: "denied",
          ...meta,
          metadata: { status: user.status },
        });
        throw AppError.forbidden("Account is not active", "ACCOUNT_INACTIVE");
      }

      const rawRefreshToken = generateOpaqueToken(32);
      const tokenHash = sha256Hex(rawRefreshToken);
      const familyId = randomUUID();

      await db.withTransaction(async (tx) => {
        await updateLastLogin(tx, user.id);
        await insertRefreshToken(tx, {
          userId: user.id,
          familyId,
          tokenHash,
          expiresAt: refreshExpiryDate(),
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        });
        await insertAuditLog(tx, {
          actorUserId: user.id,
          action: "auth.login_success",
          resourceType: "auth",
          resourceId: user.id,
          status: "success",
          ...meta,
          metadata: { role: user.role_name },
        });
      });

      const accessToken = signAccessToken(
        { sub: user.id, email: user.email, role: user.role_name },
        env,
      );

      return {
        user: {
          id: user.id,
          email: user.email,
          fullName: user.full_name,
          role: user.role_name,
          permissions: user.permissions,
        },
        accessToken,
        refreshToken: rawRefreshToken,
        expiresInSeconds: env.JWT_ACCESS_TTL_SECONDS,
      };
    },

    async refresh(rawRefreshToken: string, meta: RequestMeta): Promise<AuthSessionResult> {
      const tokenHash = sha256Hex(rawRefreshToken);
      const existing = await findRefreshTokenByHash(db, tokenHash);

      if (!existing) {
        throw AppError.unauthorized("Invalid refresh token", "REFRESH_TOKEN_INVALID");
      }

      // Reuse or revocation check: revoke whole family immediately if token was already used/revoked
      if (existing.used_at || existing.revoked_at) {
        await revokeRefreshTokenFamily(db, existing.family_id);
        await recordAuditSafe(db, logger, {
          actorUserId: existing.user_id,
          action: "auth.refresh_reuse_detected",
          resourceType: "refresh_token",
          resourceId: existing.family_id,
          status: "denied",
          ...meta,
          metadata: { familyId: existing.family_id },
        });
        throw AppError.unauthorized(
          "Refresh token reuse detected; session family revoked",
          "REFRESH_TOKEN_REUSED",
        );
      }

      if (new Date(existing.expires_at).getTime() <= Date.now()) {
        await revokeRefreshTokenFamily(db, existing.family_id);
        throw AppError.unauthorized("Refresh token has expired", "REFRESH_TOKEN_EXPIRED");
      }

      const user = await findUserByIdWithPermissions(db, existing.user_id);
      if (!user || user.status !== "active") {
        await revokeRefreshTokenFamily(db, existing.family_id);
        throw AppError.unauthorized("Account is inactive", "ACCOUNT_INACTIVE");
      }

      const nextRawToken = generateOpaqueToken(32);
      const nextHash = sha256Hex(nextRawToken);

      await db.withTransaction(async (tx) => {
        const inserted = await insertRefreshToken(tx, {
          userId: user.id,
          familyId: existing.family_id,
          tokenHash: nextHash,
          expiresAt: refreshExpiryDate(),
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        });
        await markRefreshTokenRotated(tx, existing.id, inserted.id);
        await insertAuditLog(tx, {
          actorUserId: user.id,
          action: "auth.token_refreshed",
          resourceType: "refresh_token",
          resourceId: inserted.id,
          status: "success",
          ...meta,
        });
      });

      const accessToken = signAccessToken(
        { sub: user.id, email: user.email, role: user.role_name },
        env,
      );

      return {
        user: {
          id: user.id,
          email: user.email,
          fullName: user.full_name,
          role: user.role_name,
          permissions: user.permissions,
        },
        accessToken,
        refreshToken: nextRawToken,
        expiresInSeconds: env.JWT_ACCESS_TTL_SECONDS,
      };
    },

    async logout(rawRefreshToken: string | undefined, meta: RequestMeta): Promise<void> {
      if (!rawRefreshToken) return;
      const existing = await findRefreshTokenByHash(db, sha256Hex(rawRefreshToken));
      if (!existing) return;

      await db.withTransaction(async (tx) => {
        await revokeRefreshTokenFamily(tx, existing.family_id);
        await insertAuditLog(tx, {
          actorUserId: existing.user_id,
          action: "auth.logout",
          resourceType: "auth",
          resourceId: existing.family_id,
          status: "success",
          ...meta,
        });
      });
    },

    async logoutAll(userId: string, meta: RequestMeta): Promise<void> {
      await db.withTransaction(async (tx) => {
        await revokeAllUserRefreshTokens(tx, userId);
        await insertAuditLog(tx, {
          actorUserId: userId,
          action: "auth.logout_all",
          resourceType: "auth",
          resourceId: userId,
          status: "success",
          ...meta,
        });
      });
    },
  };
}
