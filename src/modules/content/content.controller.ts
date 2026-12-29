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
  siteConfigKeySchema,
  slugSchema,
  upsertBlogCategorySchema,
  upsertBlogSchema,
  upsertOfferingSchema,
  upsertProviderSchema,
  upsertSectorSchema,
  upsertSiteConfigSchema,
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

    async listBlogCategories(_req: Request, res: Response): Promise<void> {
      const items = await service.listBlogCategories();
      sendSuccess(res, items, "Blog categories retrieved");
    },

    async saveBlogCategory(req: Request, res: Response): Promise<void> {
      if (!req.user) throw AppError.unauthorized();
      const payload = upsertBlogCategorySchema.parse(req.body);
      const saved = await service.saveBlogCategory(
        req.user,
        payload,
        extractRequestContext(req),
      );
      sendSuccess(res, saved, "Blog category saved", req.method === "POST" ? 201 : 200);
    },

    async getConfig(req: Request, res: Response): Promise<void> {
      const key = siteConfigKeySchema.parse(req.params.key);
      const cfg = await service.getConfig(key);
      sendSuccess(res, cfg, "Configuration retrieved");
    },

    async saveConfig(req: Request, res: Response): Promise<void> {
      if (!req.user) throw AppError.unauthorized();
      const key = siteConfigKeySchema.parse(req.params.key);
      const { payload } = upsertSiteConfigSchema.parse(req.body);
      const saved = await service.saveConfig(
        req.user,
        key,
        payload,
        extractRequestContext(req),
      );
      sendSuccess(res, saved, "Configuration saved");
    },

    async enrichProvider(req: Request, res: Response): Promise<void> {
      if (!req.user) throw AppError.unauthorized();
      const slug = slugSchema.parse(req.params.slug);
      const force = Boolean((req.body as { force?: boolean } | undefined)?.force ?? true);
      const result = await service.enrichProvider(
        req.user,
        slug,
        force,
        extractRequestContext(req),
      );
      sendSuccess(res, result, `Provider '${slug}' enriched via WikiBase SDK`);
    },

    async enrichAllProviders(req: Request, res: Response): Promise<void> {
      if (!req.user) throw AppError.unauthorized();
      const force = Boolean((req.body as { force?: boolean } | undefined)?.force);
      const result = await service.enrichAllProviders(
        req.user,
        force,
        extractRequestContext(req),
      );
      sendSuccess(res, result, "Bulk WikiBase provider enrichment completed");
    },

    async enrichAllSectors(req: Request, res: Response): Promise<void> {
      if (!req.user) throw AppError.unauthorized();
      const force = Boolean((req.body as { force?: boolean } | undefined)?.force);
      const result = await service.enrichAllSectors(
        req.user,
        force,
        extractRequestContext(req),
      );
      sendSuccess(res, result, "Sector one-liners and descriptions updated");
    },

    async fetchProviderNews(req: Request, res: Response): Promise<void> {
      if (!req.user) throw AppError.unauthorized();
      const slug = slugSchema.parse(req.params.slug);
      const sectorSlug = (req.body as { sectorSlug?: string } | undefined)?.sectorSlug;
      const result = await service.fetchProviderNews(
        req.user,
        slug,
        sectorSlug,
        extractRequestContext(req),
      );
      sendSuccess(res, result, `News synced for '${slug}' (${result.sourceUsed})`);
    },

    async fetchOfferingNews(req: Request, res: Response): Promise<void> {
      if (!req.user) throw AppError.unauthorized();
      const slug = slugSchema.parse(req.params.slug);
      const result = await service.fetchOfferingNews(
        req.user,
        slug,
        extractRequestContext(req),
      );
      sendSuccess(res, result, `News synced for '${slug}' (${result.sourceUsed})`);
    },
  };
}
