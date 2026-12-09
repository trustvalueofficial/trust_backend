import type { Request, Response } from "express";
import type { DbManager } from "../../types/index.js";
import { AppError } from "../../utils/AppError.js";
import { sendSuccess } from "../../utils/apiResponse.js";
import { extractRequestContext } from "../audit/audit.service.js";
import {
  createUserSchema,
  listUsersQuerySchema,
  updateUserRoleSchema,
  updateUserStatusSchema,
  userIdParamsSchema,
} from "./users.schemas.js";
import { createUsersService } from "./users.service.js";

export function createUsersController(db: DbManager) {
  const usersService = createUsersService(db);

  return {
    async list(req: Request, res: Response): Promise<void> {
      const filters = listUsersQuerySchema.parse(req.query);
      const { items, total } = await usersService.list(filters);
      sendSuccess(res, items, "Users retrieved", 200, {
        page: filters.page,
        limit: filters.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / filters.limit)),
      });
    },

    async create(req: Request, res: Response): Promise<void> {
      if (!req.user) throw AppError.unauthorized();
      const body = createUserSchema.parse(req.body);
      const created = await usersService.create(req.user, body, extractRequestContext(req));
      sendSuccess(res, created, "User created", 201);
    },

    async updateRole(req: Request, res: Response): Promise<void> {
      if (!req.user) throw AppError.unauthorized();
      const { id } = userIdParamsSchema.parse(req.params);
      const { role } = updateUserRoleSchema.parse(req.body);
      const updated = await usersService.updateRole(
        req.user,
        id,
        role,
        extractRequestContext(req),
      );
      sendSuccess(res, updated, "User role updated");
    },

    async updateStatus(req: Request, res: Response): Promise<void> {
      if (!req.user) throw AppError.unauthorized();
      const { id } = userIdParamsSchema.parse(req.params);
      const { status } = updateUserStatusSchema.parse(req.body);
      const updated = await usersService.updateStatus(
        req.user,
        id,
        status,
        extractRequestContext(req),
      );
      sendSuccess(res, updated, "User status updated");
    },
  };
}
