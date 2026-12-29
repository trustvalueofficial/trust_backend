import type { AppEnv } from "../../config/env.js";
import type { StructuredLogger } from "../../config/logger.js";
import type { AuthenticatedUser, DbManager } from "../../types/index.js";
import { AppError } from "../../utils/AppError.js";
import { insertAuditLog } from "../audit/audit.repository.js";
import type { RequestMeta } from "../auth/auth.service.js";
import { enrichProviderWithWiki, SECTOR_COPY_META, type FactEntry } from "./brandWikiEnricher.js";
import { fetchEntityNews } from "./newsFetcher.js";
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
  type OfferingRow,
  type ProviderRow,
  type SectorRow,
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

      let nextProfile = { ...(input.profile ?? {}) };
      if (env.NODE_ENV !== "test") {
        const sectorsMap =
          nextProfile.sectors && typeof nextProfile.sectors === "object"
            ? { ...(nextProfile.sectors as Record<string, Record<string, unknown>>) }
            : {};

        const offeringList = await listContentByType<OfferingRow & Record<string, unknown>>(db, "offering", {
          page: 1,
          limit: 500,
          providerSlug: input.slug,
        });

        let enrichedWebsite: string | null = null;
        for (const [sectorKey, secVal] of Object.entries(sectorsMap)) {
          const sec = secVal && typeof secVal === "object" ? { ...secVal } : {};
          const hasAbout = Array.isArray(sec.aboutContent) && sec.aboutContent.length > 0;
          const hasFacts = Array.isArray(sec.facts) && sec.facts.length > 0;
          if (hasAbout && hasFacts) continue;

          try {
            const offeringsCount = offeringList.items.filter(
              (o) => o.sector_slug === sectorKey,
            ).length;
            const enriched = await enrichProviderWithWiki({
              slug: input.slug,
              name: input.name,
              type: typeof nextProfile.type === "string" ? nextProfile.type : "Brand",
              parentGroup:
                typeof nextProfile.parentGroup === "string" ? nextProfile.parentGroup : undefined,
              website: typeof nextProfile.website === "string" ? nextProfile.website : undefined,
              headOffice:
                typeof nextProfile.headOffice === "string" ? nextProfile.headOffice : undefined,
              sectorSlug: sectorKey,
              registration: typeof sec.registration === "string" ? sec.registration : undefined,
              existingDescription: typeof sec.description === "string" ? sec.description : undefined,
              existingAbout: Array.isArray(sec.aboutContent)
                ? (sec.aboutContent as string[])
                : undefined,
              existingTrust:
                sec.trust && typeof sec.trust === "object"
                  ? (sec.trust as Record<string, string>)
                  : undefined,
              existingFacts: Array.isArray(sec.facts) ? (sec.facts as FactEntry[]) : undefined,
              offeringsCount,
            });
            if (!hasAbout) sec.aboutContent = enriched.aboutContent;
            if (!hasFacts) sec.facts = enriched.facts;
            if (!sec.description || /sample profile/i.test(String(sec.description))) {
              sec.description = enriched.description;
            }
            if (!enrichedWebsite && enriched.officialWebsite) {
              enrichedWebsite = enriched.officialWebsite;
            }
            sectorsMap[sectorKey] = sec;
          } catch {
            // Keep save resilient even if external Wikimedia requests fail
          }
        }

        if (
          enrichedWebsite &&
          (!nextProfile.website || String(nextProfile.website).includes("example.com"))
        ) {
          nextProfile.website = enrichedWebsite;
        }
        nextProfile = { ...nextProfile, sectors: sectorsMap };
      }

      const saved = await db.withTransaction(async (tx) => {
        const row = await upsertProvider(tx, {
          ...input,
          profile: nextProfile,
          actorId: actor.id,
        });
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

    async enrichProvider(
      actor: AuthenticatedUser,
      slug: string,
      force: boolean,
      meta: RequestMeta,
    ) {
      const existing = (await getContentBySlug(db, "provider", slug, false)) as unknown as
        | ProviderRow
        | null;
      if (!existing) {
        throw AppError.notFound(`provider '${slug}' not found`, "CONTENT_NOT_FOUND");
      }

      const offeringList = await listContentByType<OfferingRow & Record<string, unknown>>(db, "offering", {
        page: 1,
        limit: 500,
        providerSlug: slug,
      });

      const prof = { ...(existing.profile ?? {}) };
      const sectorsMap =
        prof.sectors && typeof prof.sectors === "object"
          ? { ...(prof.sectors as Record<string, Record<string, unknown>>) }
          : {};

      const enrichedWordCounts: Record<string, number> = {};
      for (const [sectorKey, rawSec] of Object.entries(sectorsMap)) {
        const sec = rawSec && typeof rawSec === "object" ? { ...rawSec } : {};
        const hasAbout = Array.isArray(sec.aboutContent) && sec.aboutContent.length > 0;
        const hasFacts = Array.isArray(sec.facts) && sec.facts.length > 0;
        if (!force && hasAbout && hasFacts) continue;

        const offeringsCount = offeringList.items.filter((o) => o.sector_slug === sectorKey).length;
        const enriched = await enrichProviderWithWiki({
          slug: existing.slug,
          name: existing.name,
          type: typeof prof.type === "string" ? prof.type : "Brand",
          parentGroup: typeof prof.parentGroup === "string" ? prof.parentGroup : undefined,
          website: typeof prof.website === "string" ? prof.website : undefined,
          headOffice: typeof prof.headOffice === "string" ? prof.headOffice : undefined,
          sectorSlug: sectorKey,
          registration: typeof sec.registration === "string" ? sec.registration : undefined,
          existingDescription: typeof sec.description === "string" ? sec.description : undefined,
          existingTrust:
            sec.trust && typeof sec.trust === "object"
              ? (sec.trust as Record<string, string>)
              : undefined,
          offeringsCount,
        });

        sec.aboutContent = enriched.aboutContent;
        sec.facts = enriched.facts;
        if (force || !Array.isArray(sec.newsList) || sec.newsList.length === 0) {
          const newsRes = await fetchEntityNews({ name: existing.name, sectorSlug: sectorKey, maxRecords: 5 });
          if (newsRes.items.length > 0) {
            sec.newsList = newsRes.items;
            sec.newsSyncedAt = new Date().toISOString();
          }
        }
        if (!sec.description || /sample profile/i.test(String(sec.description))) {
          sec.description = enriched.description;
        }
        if (enriched.headquarters && !prof.headOffice) {
          prof.headOffice = enriched.headquarters;
        }
        if (
          enriched.officialWebsite &&
          (!prof.website || String(prof.website).includes("example.com"))
        ) {
          prof.website = enriched.officialWebsite;
        }
        sectorsMap[sectorKey] = sec;
        enrichedWordCounts[sectorKey] = enriched.wordCount;
      }

      const nextProfile = { ...prof, sectors: sectorsMap };
      const saved = await db.withTransaction(async (tx) => {
        const row = await upsertProvider(tx, {
          slug: existing.slug,
          name: existing.name,
          primarySectorSlug: existing.primary_sector_slug,
          status: existing.status,
          profile: nextProfile,
          seo: existing.seo ?? {},
          actorId: actor.id,
        });
        await insertAuditLog(tx, {
          actorUserId: actor.id,
          action: "cms.provider_wiki_enriched",
          resourceType: "provider",
          resourceId: row.slug,
          status: "success",
          ...meta,
          metadata: { enrichedWordCounts, force },
        });
        return row;
      });

      if (saved.status === "published") {
        void notifyFrontendRevalidation("provider", saved.slug, "upsert");
      }

      return { provider: saved, wordCounts: enrichedWordCounts };
    },

    async enrichAllProviders(actor: AuthenticatedUser, force: boolean, meta: RequestMeta) {
      const { items } = await listContentByType<ProviderRow & Record<string, unknown>>(db, "provider", {
        page: 1,
        limit: 1000,
      });

      const results: Array<{ slug: string; wordCounts: Record<string, number> }> = [];
      for (const row of items) {
        const res = await this.enrichProvider(actor, row.slug, force, meta);
        results.push({ slug: row.slug, wordCounts: res.wordCounts });
      }
      return { totalProcessed: results.length, results };
    },

    async enrichAllSectors(actor: AuthenticatedUser, force: boolean, meta: RequestMeta) {
      const { items } = await listContentByType<SectorRow & Record<string, unknown>>(db, "sector", {
        page: 1,
        limit: 200,
      });

      let updated = 0;
      for (const row of items) {
        const copy = SECTOR_COPY_META[row.slug];
        if (!copy) continue;
        const cfg = { ...(row.config ?? {}) };
        const hasOneLiner = typeof cfg.oneLiner === "string" && cfg.oneLiner.trim().length > 10;
        if (!force && hasOneLiner && row.description.trim().length > 60) continue;

        await db.withTransaction(async (tx) => {
          await upsertSector(tx, {
            slug: row.slug,
            name: row.name,
            icon: row.icon,
            description: copy.description,
            status: row.status,
            config: {
              ...cfg,
              oneLiner: copy.oneLiner,
              watch: copy.watch,
              regulator: copy.regulator,
            },
            seo: row.seo ?? {},
            actorId: actor.id,
          });
        });
        updated++;
        if (row.status === "published") {
          void notifyFrontendRevalidation("sector", row.slug, "upsert");
        }
      }

      await db.withTransaction(async (tx) => {
        await insertAuditLog(tx, {
          actorUserId: actor.id,
          action: "cms.sectors_enriched",
          resourceType: "sector",
          resourceId: "all",
          status: "success",
          ...meta,
          metadata: { updated, total: items.length },
        });
      });

      return { total: items.length, updated };
    },

    async fetchProviderNews(
      actor: AuthenticatedUser,
      slug: string,
      sectorSlug: string | undefined,
      meta: RequestMeta,
    ) {
      const existing = await getContentBySlug<ProviderRow & Record<string, unknown>>(db, "provider", slug, false);
      if (!existing) throw AppError.notFound("Provider not found");

      const prof = { ...(existing.profile ?? {}) } as Record<string, unknown>;
      const sectorsMap =
        prof.sectors && typeof prof.sectors === "object"
          ? { ...(prof.sectors as Record<string, Record<string, unknown>>) }
          : {};
      const targetSector = sectorSlug || existing.primary_sector_slug || Object.keys(sectorsMap)[0] || "insurance";
      const sec = { ...(sectorsMap[targetSector] ?? {}) };

      const newsRes = await fetchEntityNews({ name: existing.name, sectorSlug: targetSector, maxRecords: 6 });
      if (newsRes.items.length > 0) {
        sec.newsList = newsRes.items;
        sec.newsSyncedAt = new Date().toISOString();
        sectorsMap[targetSector] = sec;
        const nextProfile = { ...prof, sectors: sectorsMap };

        const saved = await db.withTransaction(async (tx) => {
          const row = await upsertProvider(tx, {
            slug: existing.slug,
            name: existing.name,
            primarySectorSlug: existing.primary_sector_slug,
            status: existing.status,
            profile: nextProfile,
            seo: existing.seo ?? {},
            actorId: actor.id,
          });
          await insertAuditLog(tx, {
            actorUserId: actor.id,
            action: "cms.provider_news_synced",
            resourceType: "provider",
            resourceId: row.slug,
            status: "success",
            ...meta,
            metadata: { sourceUsed: newsRes.sourceUsed, count: newsRes.items.length },
          });
          return row;
        });

        if (saved.status === "published") {
          void notifyFrontendRevalidation("provider", saved.slug, "upsert");
        }
        return { provider: saved, newsList: newsRes.items, sourceUsed: newsRes.sourceUsed };
      }

      return {
        provider: existing,
        newsList: Array.isArray(sec.newsList) ? sec.newsList : [],
        sourceUsed: newsRes.sourceUsed,
      };
    },

    async fetchOfferingNews(actor: AuthenticatedUser, slug: string, meta: RequestMeta) {
      const existing = await getContentBySlug<OfferingRow & Record<string, unknown>>(db, "offering", slug, false);
      if (!existing) throw AppError.notFound("Offering not found");

      const attributes = { ...(existing.attributes ?? {}) } as Record<string, unknown>;
      const newsRes = await fetchEntityNews({
        name: existing.name,
        sectorSlug: existing.sector_slug || "insurance",
        maxRecords: 6,
      });

      if (newsRes.items.length > 0) {
        attributes.newsList = newsRes.items;
        attributes.newsSyncedAt = new Date().toISOString();
        const saved = await db.withTransaction(async (tx) => {
          const row = await upsertOffering(tx, {
            slug: existing.slug,
            sectorSlug: existing.sector_slug,
            categorySlug: existing.category_slug,
            providerSlug: existing.provider_slug,
            name: existing.name,
            status: existing.status,
            attributes,
            seo: existing.seo ?? {},
            actorId: actor.id,
          });
          await insertAuditLog(tx, {
            actorUserId: actor.id,
            action: "cms.offering_news_synced",
            resourceType: "offering",
            resourceId: row.slug,
            status: "success",
            ...meta,
            metadata: { sourceUsed: newsRes.sourceUsed, count: newsRes.items.length },
          });
          return row;
        });

        if (saved.status === "published") {
          void notifyFrontendRevalidation("offering", saved.slug, "upsert");
        }
        return { offering: saved, newsList: newsRes.items, sourceUsed: newsRes.sourceUsed };
      }

      return {
        offering: existing,
        newsList: Array.isArray(attributes.newsList) ? attributes.newsList : [],
        sourceUsed: newsRes.sourceUsed,
      };
    },
  };
}
