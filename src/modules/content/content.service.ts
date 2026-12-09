import type { AppEnv } from "../../config/env.js";
import type { StructuredLogger } from "../../config/logger.js";
import type { AuthenticatedUser, DbManager } from "../../types/index.js";
import { AppError } from "../../utils/AppError.js";
import { insertAuditLog } from "../audit/audit.repository.js";
import type { RequestMeta } from "../auth/auth.service.js";
import {
  deleteContentBySlug,
  getContentBySlug,
  getSiteConfig,
  listBlogCategories,
  listContentByType,
  updateContentStatus,
  upsertBlog,
  upsertBlogCategory,
  upsertOffering,
  upsertProvider,
  upsertSector,
  upsertSiteConfig,
  type ContentEntityType,
  type ListContentFilters,
} from "./content.repository.js";
import type { ContentStatus } from "./content.schemas.js";

const PUBLISH_STATES = new Set<ContentStatus>(["approved", "published", "scheduled"]);

function assertCanSetStatus(actor: AuthenticatedUser, status: ContentStatus): void {
  if (PUBLISH_STATES.has(status) && !actor.permissions.includes("content:publish")) {
    throw AppError.forbidden(
      `Publishing or approving content requires content:publish permission`,
      "PUBLISH_PERMISSION_REQUIRED",
    );
  }
}

export function createContentService(
  env: AppEnv,
  db: DbManager,
  logger: StructuredLogger,
) {
  async function notifyFrontendRevalidation(
    entityType: ContentEntityType,
    slug: string,
    action: "upsert" | "publish" | "delete",
  ): Promise<void> {
    if (!env.FRONTEND_REVALIDATE_URL) return;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      timer.unref();
      await fetch(env.FRONTEND_REVALIDATE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(env.FRONTEND_REVALIDATE_SECRET
            ? { Authorization: `Bearer ${env.FRONTEND_REVALIDATE_SECRET}` }
            : {}),
        },
        body: JSON.stringify({ entityType, slug, action, timestamp: new Date().toISOString() }),
        signal: controller.signal,
      });
    } catch (err) {
      logger.warn("Frontend cache revalidation failed (non-blocking)", {
        entityType,
        slug,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    list(type: ContentEntityType, filters: ListContentFilters) {
      return listContentByType(db, type, filters);
    },

    async get(type: ContentEntityType, slug: string) {
      const item = await getContentBySlug(db, type, slug, false);
      if (!item) {
        throw AppError.notFound(`${type} '${slug}' not found`, "CONTENT_NOT_FOUND");
      }
      return item;
    },

    async saveSector(
      actor: AuthenticatedUser,
      input: Parameters<typeof upsertSector>[1] extends infer P
        ? Omit<P, "actorId">
        : never,
      meta: RequestMeta,
    ) {
      assertCanSetStatus(actor, input.status);
      const saved = await db.withTransaction(async (tx) => {
        const row = await upsertSector(tx, { ...input, actorId: actor.id });
        await insertAuditLog(tx, {
          actorUserId: actor.id,
          action: "cms.sector_saved",
          resourceType: "sector",
          resourceId: row.slug,
          status: "success",
          ...meta,
          metadata: { status: row.status },
        });
        return row;
      });
      if (saved.status === "published") {
        void notifyFrontendRevalidation("sector", saved.slug, "upsert");
      }
      return saved;
    },

    async saveBlog(
      actor: AuthenticatedUser,
      input: Omit<Parameters<typeof upsertBlog>[1], "actorId">,
      meta: RequestMeta,
    ) {
      assertCanSetStatus(actor, input.status);
      const saved = await db.withTransaction(async (tx) => {
        const row = await upsertBlog(tx, { ...input, actorId: actor.id });
        await insertAuditLog(tx, {
          actorUserId: actor.id,
          action: "cms.blog_saved",
          resourceType: "blog",
          resourceId: row.slug,
          status: "success",
          ...meta,
          metadata: { status: row.status },
        });
        return row;
      });
      if (saved.status === "published") {
        void notifyFrontendRevalidation("blog", saved.slug, "upsert");
      }
      return saved;
    },

    async saveProvider(
      actor: AuthenticatedUser,
      input: Omit<Parameters<typeof upsertProvider>[1], "actorId">,
      meta: RequestMeta,
    ) {
      assertCanSetStatus(actor, input.status);
      const saved = await db.withTransaction(async (tx) => {
        const row = await upsertProvider(tx, { ...input, actorId: actor.id });
        await insertAuditLog(tx, {
          actorUserId: actor.id,
          action: "cms.provider_saved",
          resourceType: "provider",
          resourceId: row.slug,
          status: "success",
          ...meta,
          metadata: { status: row.status },
        });
        return row;
      });
      if (saved.status === "published") {
        void notifyFrontendRevalidation("provider", saved.slug, "upsert");
      }
      return saved;
    },

    async saveOffering(
      actor: AuthenticatedUser,
      input: Omit<Parameters<typeof upsertOffering>[1], "actorId">,
      meta: RequestMeta,
    ) {
      assertCanSetStatus(actor, input.status);
      const saved = await db.withTransaction(async (tx) => {
        const row = await upsertOffering(tx, { ...input, actorId: actor.id });
        await insertAuditLog(tx, {
          actorUserId: actor.id,
          action: "cms.offering_saved",
          resourceType: "offering",
          resourceId: row.slug,
          status: "success",
          ...meta,
          metadata: { status: row.status },
        });
        return row;
      });
      if (saved.status === "published") {
        void notifyFrontendRevalidation("offering", saved.slug, "upsert");
      }
      return saved;
    },

    async publish(
      actor: AuthenticatedUser,
      type: ContentEntityType,
      slug: string,
      meta: RequestMeta,
    ) {
      const updated = await db.withTransaction(async (tx) => {
        const row = await updateContentStatus(tx, type, slug, "published", actor.id);
        if (!row) {
          throw AppError.notFound(`${type} '${slug}' not found`, "CONTENT_NOT_FOUND");
        }
        await insertAuditLog(tx, {
          actorUserId: actor.id,
          action: `cms.${type}_published`,
          resourceType: type,
          resourceId: slug,
          status: "success",
          ...meta,
        });
        return row;
      });
      void notifyFrontendRevalidation(type, slug, "publish");
      return updated;
    },

    async remove(
      actor: AuthenticatedUser,
      type: ContentEntityType,
      slug: string,
      meta: RequestMeta,
    ) {
      await db.withTransaction(async (tx) => {
        const deleted = await deleteContentBySlug(tx, type, slug);
        if (!deleted) {
          throw AppError.notFound(`${type} '${slug}' not found`, "CONTENT_NOT_FOUND");
        }
        await insertAuditLog(tx, {
          actorUserId: actor.id,
          action: `cms.${type}_deleted`,
          resourceType: type,
          resourceId: slug,
          status: "success",
          ...meta,
        });
      });
      void notifyFrontendRevalidation(type, slug, "delete");
    },

    listBlogCategories() {
      return listBlogCategories(db);
    },

    async saveBlogCategory(
      actor: AuthenticatedUser,
      input: Omit<Parameters<typeof upsertBlogCategory>[1], "actorId">,
      meta: RequestMeta,
    ) {
      return db.withTransaction(async (tx) => {
        const saved = await upsertBlogCategory(tx, { ...input, actorId: actor.id });
        await insertAuditLog(tx, {
          actorUserId: actor.id,
          action: "cms.blog_category_saved",
          resourceType: "blog_category",
          resourceId: saved.slug,
          status: "success",
          ...meta,
        });
        return saved;
      });
    },

    async getConfig(key: string) {
      const cfg = await getSiteConfig(db, key);
      return cfg ?? { config_key: key, payload: {}, updated_at: new Date().toISOString() };
    },

    async saveConfig(
      actor: AuthenticatedUser,
      key: string,
      payload: Record<string, unknown>,
      meta: RequestMeta,
    ) {
      return db.withTransaction(async (tx) => {
        const saved = await upsertSiteConfig(tx, key, payload, actor.id);
        await insertAuditLog(tx, {
          actorUserId: actor.id,
          action: "cms.site_config_saved",
          resourceType: "site_config",
          resourceId: key,
          status: "success",
          ...meta,
        });
        return saved;
      });
    },
  };
}
