import type { Request, Response } from "express";
import { z } from "zod";
import type { DbManager } from "../../types/index.js";
import { sendSuccess } from "../../utils/apiResponse.js";
import { queryAuditLogs } from "./audit.repository.js";

const auditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  action: z.string().trim().min(1).max(128).optional(),
  resourceType: z.string().trim().min(1).max(64).optional(),
  status: z.enum(["success", "failure", "denied"]).optional(),
  actorUserId: z.string().uuid().optional(),
});

export function createAuditController(db: DbManager) {
  return {
    async list(req: Request, res: Response): Promise<void> {
      const filters = auditQuerySchema.parse(req.query);
      const { items, total } = await queryAuditLogs(db, filters);
      sendSuccess(res, items, "Audit logs retrieved", 200, {
        page: filters.page,
        limit: filters.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / filters.limit)),
      });
    },
  };
}
