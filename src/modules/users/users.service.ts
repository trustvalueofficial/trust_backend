import type { AuthenticatedUser, DbManager, RoleName, UserStatus } from "../../types/index.js";
import { AppError } from "../../utils/AppError.js";
import { hashPassword } from "../../utils/security.js";
import { insertAuditLog } from "../audit/audit.repository.js";
import { revokeAllUserRefreshTokens } from "../auth/auth.repository.js";
import type { RequestMeta } from "../auth/auth.service.js";
import {
  countActiveSuperAdmins,
  findRoleIdByName,
  findUserSummaryById,
  insertUser,
  listUsers,
} from "./users.repository.js";

export function createUsersService(db: DbManager) {
  return {
    list(filters: { page: number; limit: number; role?: RoleName; status?: UserStatus }) {
      return listUsers(db, filters);
    },

    async create(
      actor: AuthenticatedUser,
      input: { email: string; password: string; fullName: string; role: RoleName },
      meta: RequestMeta,
    ) {
      if (input.role === "super_admin" && actor.role !== "super_admin") {
        throw AppError.forbidden("Only a Super Admin can create another Super Admin");
      }

      const roleId = await findRoleIdByName(db, input.role);
      if (!roleId) {
        throw AppError.badRequest("Invalid role specified", "INVALID_ROLE");
      }

      const passwordHash = await hashPassword(input.password);

      return db.withTransaction(async (tx) => {
        const created = await insertUser(tx, {
          email: input.email,
          passwordHash,
          fullName: input.fullName,
          roleId,
        });
        await insertAuditLog(tx, {
          actorUserId: actor.id,
          action: "users.created",
          resourceType: "user",
          resourceId: created.id,
          status: "success",
          ...meta,
          metadata: { email: created.email, role: created.role },
        });
        return created;
      });
    },

    async updateRole(
      actor: AuthenticatedUser,
      targetUserId: string,
      newRole: RoleName,
      meta: RequestMeta,
    ) {
      if (newRole === "super_admin" && actor.role !== "super_admin") {
        throw AppError.forbidden("Only a Super Admin can assign the super_admin role");
      }

      const target = await findUserSummaryById(db, targetUserId);
      if (!target) {
        throw AppError.notFound("User not found", "USER_NOT_FOUND");
      }

      if (target.role === "super_admin" && actor.role !== "super_admin") {
        throw AppError.forbidden("Only a Super Admin can modify another Super Admin");
      }

      if (target.role === "super_admin" && newRole !== "super_admin") {
        const activeCount = await countActiveSuperAdmins(db);
        if (activeCount <= 1) {
          throw AppError.conflict(
            "Cannot demote the last active Super Admin",
            "LAST_SUPERADMIN_GUARD",
          );
        }
      }

      const roleId = await findRoleIdByName(db, newRole);
      if (!roleId) {
        throw AppError.badRequest("Invalid role specified", "INVALID_ROLE");
      }

      return db.withTransaction(async (tx) => {
        await tx.query("UPDATE users SET role_id = $2, updated_at = NOW() WHERE id = $1", [
          targetUserId,
          roleId,
        ]);
        const updated = await findUserSummaryById(tx, targetUserId);
        await insertAuditLog(tx, {
          actorUserId: actor.id,
          action: "users.role_updated",
          resourceType: "user",
          resourceId: targetUserId,
          status: "success",
          ...meta,
          metadata: { previousRole: target.role, newRole },
        });
        return updated;
      });
    },

    async updateStatus(
      actor: AuthenticatedUser,
      targetUserId: string,
      newStatus: UserStatus,
      meta: RequestMeta,
    ) {
      if (actor.id === targetUserId && newStatus !== "active") {
        throw AppError.badRequest("You cannot suspend or disable your own account");
      }

      const target = await findUserSummaryById(db, targetUserId);
      if (!target) {
        throw AppError.notFound("User not found", "USER_NOT_FOUND");
      }

      if (target.role === "super_admin" && actor.role !== "super_admin") {
        throw AppError.forbidden("Only a Super Admin can modify another Super Admin");
      }

      if (target.role === "super_admin" && newStatus !== "active") {
        const activeCount = await countActiveSuperAdmins(db);
        if (activeCount <= 1) {
          throw AppError.conflict(
            "Cannot deactivate the last active Super Admin",
            "LAST_SUPERADMIN_GUARD",
          );
        }
      }

      return db.withTransaction(async (tx) => {
        await tx.query("UPDATE users SET status = $2, updated_at = NOW() WHERE id = $1", [
          targetUserId,
          newStatus,
        ]);
        if (newStatus !== "active") {
          await revokeAllUserRefreshTokens(tx, targetUserId);
        }
        const updated = await findUserSummaryById(tx, targetUserId);
        await insertAuditLog(tx, {
          actorUserId: actor.id,
          action: "users.status_updated",
          resourceType: "user",
          resourceId: targetUserId,
          status: "success",
          ...meta,
          metadata: { previousStatus: target.status, newStatus },
        });
        return updated;
      });
    },
  };
}
