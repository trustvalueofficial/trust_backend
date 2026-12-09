import type { Request, Response } from "express";
import type { AppEnv } from "../../config/env.js";
import type { StructuredLogger } from "../../config/logger.js";
import type { DbManager } from "../../types/index.js";
import { AppError } from "../../utils/AppError.js";
import { sendSuccess } from "../../utils/apiResponse.js";
import { extractRequestContext } from "../audit/audit.service.js";
import type { ContentEntityType } from "./content.repository.js";
import {
  contentListQuerySchema,
  slugSchema,
  upsertBlogSchema,
  upsertOfferingSchema,
  upsertProviderSchema,
  upsertSectorSchema,
} from "./content.schemas.js";
import { createContentService } from "./content.service.js";

export function createContentController(
  env: AppEnv,
  db: DbManager,
  logger: StructuredLogger,
) {
  const service = createContentService(env, db, logger);

  function listHandler(type: ContentEntityType) {
    return async (req: Request, res: Response): Promise<void> => {
      const filters = contentListQuerySchema.parse(req.query);
      const { items, total } = await service.list(type, filters);
      sendSuccess(res, items, `${type} list retrieved`, 200, {
        page: filters.page,
        limit: filters.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / filters.limit)),
      });
    };
  }

  function getHandler(type: ContentEntityType) {
    return async (req: Request, res: Response): Promise<void> => {
      const slug = slugSchema.parse(req.params.slug);
      const item = await service.get(type, slug);
      sendSuccess(res, item, `${type} retrieved`);
    };
  }

  function publishHandler(type: ContentEntityType) {
    return async (req: Request, res: Response): Promise<void> => {
      if (!req.user) throw AppError.unauthorized();
      const slug = slugSchema.parse(req.params.slug);
      const item = await service.publish(req.user, type, slug, extractRequestContext(req));
      sendSuccess(res, item, `${type} published`);
    };
  }

  function deleteHandler(type: ContentEntityType) {
    return async (req: Request, res: Response): Promise<void> => {
      if (!req.user) throw AppError.unauthorized();
      const slug = slugSchema.parse(req.params.slug);
      await service.remove(req.user, type, slug, extractRequestContext(req));
      sendSuccess(res, { slug, deleted: true }, `${type} deleted`);
    };
  }

  return {
    listHandler,
    getHandler,
    publishHandler,
    deleteHandler,

    async saveSector(req: Request, res: Response): Promise<void> {
      if (!req.user) throw AppError.unauthorized();
      const payload = upsertSectorSchema.parse({
        ...req.body,
        ...(req.params.slug ? { slug: req.params.slug } : {}),
      });
      const saved = await service.saveSector(req.user, payload, extractRequestContext(req));
      sendSuccess(res, saved, "Sector saved", req.method === "POST" ? 201 : 200);
    },

    async saveBlog(req: Request, res: Response): Promise<void> {
      if (!req.user) throw AppError.unauthorized();
      const payload = upsertBlogSchema.parse({
        ...req.body,
        ...(req.params.slug ? { slug: req.params.slug } : {}),
      });
      const saved = await service.saveBlog(req.user, payload, extractRequestContext(req));
      sendSuccess(res, saved, "Blog saved", req.method === "POST" ? 201 : 200);
    },

    async saveProvider(req: Request, res: Response): Promise<void> {
      if (!req.user) throw AppError.unauthorized();
      const payload = upsertProviderSchema.parse({
        ...req.body,
        ...(req.params.slug ? { slug: req.params.slug } : {}),
      });
      const saved = await service.saveProvider(req.user, payload, extractRequestContext(req));
      sendSuccess(res, saved, "Provider saved", req.method === "POST" ? 201 : 200);
    },

    async saveOffering(req: Request, res: Response): Promise<void> {
      if (!req.user) throw AppError.unauthorized();
      const payload = upsertOfferingSchema.parse({
        ...req.body,
        ...(req.params.slug ? { slug: req.params.slug } : {}),
      });
      const saved = await service.saveOffering(req.user, payload, extractRequestContext(req));
      sendSuccess(res, saved, "Offering saved", req.method === "POST" ? 201 : 200);
    },
  };
}
