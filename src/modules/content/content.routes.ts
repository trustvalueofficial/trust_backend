import { Router } from "express";
import type { AppEnv } from "../../config/env.js";
import type { StructuredLogger } from "../../config/logger.js";
import {
  createAuthenticateMiddleware,
  requireCsrfForCookieAuth,
  requirePermission,
} from "../../middlewares/auth.js";
import type { DbManager } from "../../types/index.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { createContentController } from "./content.controller.js";
import type { ContentEntityType } from "./content.repository.js";

export function createCmsContentRouter(
  env: AppEnv,
  db: DbManager,
  logger: StructuredLogger,
): Router {
  const router = Router();
  const controller = createContentController(env, db, logger);
  const authenticate = createAuthenticateMiddleware(env, db);

  router.use(authenticate, requireCsrfForCookieAuth);

  const registerEntityRoutes = (
    pathPrefix: string,
    type: ContentEntityType,
    saveHandler: typeof controller.saveSector,
  ) => {
    router.get(
      pathPrefix,
      requirePermission(db, logger, "content:read"),
      asyncHandler(controller.listHandler(type)),
    );
    router.get(
      `${pathPrefix}/:slug`,
      requirePermission(db, logger, "content:read"),
      asyncHandler(controller.getHandler(type)),
    );
    router.post(
      pathPrefix,
      requirePermission(db, logger, "content:write"),
      asyncHandler(saveHandler),
    );
    router.put(
      `${pathPrefix}/:slug`,
      requirePermission(db, logger, "content:write"),
      asyncHandler(saveHandler),
    );
    router.post(
      `${pathPrefix}/:slug/publish`,
      requirePermission(db, logger, "content:publish"),
      asyncHandler(controller.publishHandler(type)),
    );
    router.delete(
      `${pathPrefix}/:slug`,
      requirePermission(db, logger, "content:delete"),
      asyncHandler(controller.deleteHandler(type)),
    );
  };

  router.post(
    "/providers/enrich-all",
    requirePermission(db, logger, "content:write"),
    asyncHandler(controller.enrichAllProviders),
  );
  router.post(
    "/providers/:slug/enrich",
    requirePermission(db, logger, "content:write"),
    asyncHandler(controller.enrichProvider),
  );
  router.post(
    "/providers/:slug/news",
    requirePermission(db, logger, "content:write"),
    asyncHandler(controller.fetchProviderNews),
  );
  router.post(
    "/offerings/:slug/news",
    requirePermission(db, logger, "content:write"),
    asyncHandler(controller.fetchOfferingNews),
  );
  router.post(
    "/sectors/enrich-all",
    requirePermission(db, logger, "content:write"),
    asyncHandler(controller.enrichAllSectors),
  );

  registerEntityRoutes("/sectors", "sector", controller.saveSector);
  registerEntityRoutes("/blogs", "blog", controller.saveBlog);
  registerEntityRoutes("/providers", "provider", controller.saveProvider);
  registerEntityRoutes("/offerings", "offering", controller.saveOffering);

  router.get(
    "/blog-categories",
    requirePermission(db, logger, "content:read"),
    asyncHandler(controller.listBlogCategories),
  );
  router.put(
    "/blog-categories",
    requirePermission(db, logger, "content:write"),
    asyncHandler(controller.saveBlogCategory),
  );
  router.post(
    "/blog-categories",
    requirePermission(db, logger, "content:write"),
    asyncHandler(controller.saveBlogCategory),
  );

  router.get(
    "/configs/:key",
    requirePermission(db, logger, "content:read"),
    asyncHandler(controller.getConfig),
  );
  router.put(
    "/configs/:key",
    requirePermission(db, logger, "content:write"),
    asyncHandler(controller.saveConfig),
  );

  return router;
}
