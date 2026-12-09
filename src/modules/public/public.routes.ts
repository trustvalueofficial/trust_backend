import { Router } from "express";
import type { DbManager } from "../../types/index.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { createPublicContentController } from "./public.controller.js";

export function createPublicRouter(db: DbManager): Router {
  const router = Router();
  const controller = createPublicContentController(db);

  router.get("/sectors", asyncHandler(controller.listPublished("sector")));
  router.get("/sectors/:slug", asyncHandler(controller.getPublished("sector")));

  router.get("/blogs", asyncHandler(controller.listPublished("blog")));
  router.get("/blogs/:slug", asyncHandler(controller.getPublished("blog")));

  router.get("/providers", asyncHandler(controller.listPublished("provider")));
  router.get("/providers/:slug", asyncHandler(controller.getPublished("provider")));

  router.get("/offerings", asyncHandler(controller.listPublished("offering")));
  router.get("/offerings/:slug", asyncHandler(controller.getPublished("offering")));

  router.get("/blog-categories", asyncHandler(controller.listBlogCategories));
  router.get("/configs/:key", asyncHandler(controller.getPublicConfig));

  return router;
}
