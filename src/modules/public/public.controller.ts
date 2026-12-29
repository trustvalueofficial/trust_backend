import type { Request, Response } from "express";
import type { DbManager } from "../../types/index.js";
import { AppError } from "../../utils/AppError.js";
import { sendSuccess } from "../../utils/apiResponse.js";
import {
  getContentBySlug,
  getSiteConfig,
  listBlogCategories,
  listContentByType,
  upsertOffering,
  upsertProvider,
  type BlogRow,
  type ContentEntityType,
  type OfferingRow,
  type ProviderRow,
  type SectorRow,
} from "../content/content.repository.js";
import { fetchEntityNews, isNewsSyncStale } from "../content/newsFetcher.js";
import {
  contentListQuerySchema,
  siteConfigKeySchema,
  slugSchema,
} from "../content/content.schemas.js";

function sanitizeSector(row: SectorRow) {
  return {
    slug: row.slug,
    name: row.name,
    icon: row.icon,
    description: row.description,
    config: row.config,
    seo: row.seo,
    publishedAt: row.published_at,
  };
}

function sanitizeBlog(row: BlogRow) {
  return {
    slug: row.slug,
    title: row.title,
    sectorSlug: row.sector_slug,
    categorySlug: row.category_slug,
    summary: row.summary,
    body: row.body,
    authorName: row.author_name,
    readTime: row.read_time,
    metadata: row.metadata,
    seo: row.seo,
    publishedAt: row.published_at,
  };
}

function sanitizeProvider(row: ProviderRow) {
  return {
    slug: row.slug,
    name: row.name,
    primarySectorSlug: row.primary_sector_slug,
    profile: row.profile,
    seo: row.seo,
    publishedAt: row.published_at,
  };
}

function sanitizeOffering(row: OfferingRow) {
  return {
    slug: row.slug,
    name: row.name,
    providerSlug: row.provider_slug,
    sectorSlug: row.sector_slug,
    categorySlug: row.category_slug,
    attributes: row.attributes,
    seo: row.seo,
    publishedAt: row.published_at,
  };
}

const SANITIZERS: Record<ContentEntityType, (row: never) => unknown> = {
  sector: sanitizeSector as (row: never) => unknown,
  blog: sanitizeBlog as (row: never) => unknown,
  provider: sanitizeProvider as (row: never) => unknown,
  offering: sanitizeOffering as (row: never) => unknown,
};

export function createPublicContentController(db: DbManager) {
  const inFlightNewsRefresh = new Set<string>();

  async function ensureNewsFresh(type: ContentEntityType, item: unknown): Promise<unknown> {
    if (process.env.NODE_ENV === "test") return item;
    if (type !== "provider" && type !== "offering") return item;

    if (type === "provider") {
      const row = item as ProviderRow;
      const lockKey = `provider:${row.slug}`;
      const prof = { ...(row.profile ?? {}) } as Record<string, unknown>;
      const sectorsMap =
        prof.sectors && typeof prof.sectors === "object"
          ? { ...(prof.sectors as Record<string, Record<string, unknown>>) }
          : {};
      const sectorKey = row.primary_sector_slug || Object.keys(sectorsMap)[0] || "insurance";
      const sec = { ...(sectorsMap[sectorKey] ?? {}) };
      const hasNews = Array.isArray(sec.newsList) && sec.newsList.length > 0;
      if (!isNewsSyncStale(sec.newsSyncedAt, hasNews) || inFlightNewsRefresh.has(lockKey)) {
        return item;
      }

      const runRefresh = async (): Promise<ProviderRow> => {
        inFlightNewsRefresh.add(lockKey);
        try {
          const res = await fetchEntityNews({ name: row.name, sectorSlug: sectorKey, maxRecords: 5 });
          if (res.items.length > 0) {
            sec.newsList = res.items;
            sec.newsSyncedAt = new Date().toISOString();
            sectorsMap[sectorKey] = sec;
            const nextProfile = { ...prof, sectors: sectorsMap };
            await db.withTransaction(async (tx) => {
              await upsertProvider(tx, {
                slug: row.slug,
                name: row.name,
                primarySectorSlug: row.primary_sector_slug,
                status: row.status,
                profile: nextProfile,
                seo: row.seo ?? {},
                actorId: row.id,
              });
            });
            return { ...row, profile: nextProfile };
          }
        } catch {
          // Non-blocking fallback
        } finally {
          inFlightNewsRefresh.delete(lockKey);
        }
        return row;
      };

      // If completely missing news, await so first visitor (and Cloud Run) gets live news immediately
      if (!hasNews) {
        return await runRefresh();
      }
      void runRefresh();
      return item;
    }

    const row = item as OfferingRow;
    const lockKey = `offering:${row.slug}`;
    const attrs = { ...(row.attributes ?? {}) } as Record<string, unknown>;
    const hasNews = Array.isArray(attrs.newsList) && attrs.newsList.length > 0;
    if (!isNewsSyncStale(attrs.newsSyncedAt, hasNews) || inFlightNewsRefresh.has(lockKey)) {
      return item;
    }

    const runOfferingRefresh = async (): Promise<OfferingRow> => {
      inFlightNewsRefresh.add(lockKey);
      try {
        const res = await fetchEntityNews({
          name: row.name,
          sectorSlug: row.sector_slug || "insurance",
          maxRecords: 5,
        });
        if (res.items.length > 0) {
          attrs.newsList = res.items;
          attrs.newsSyncedAt = new Date().toISOString();
          await db.withTransaction(async (tx) => {
            await upsertOffering(tx, {
              slug: row.slug,
              sectorSlug: row.sector_slug,
              categorySlug: row.category_slug,
              providerSlug: row.provider_slug,
              name: row.name,
              status: row.status,
              attributes: attrs,
              seo: row.seo ?? {},
              actorId: row.id,
            });
          });
          return { ...row, attributes: attrs };
        }
      } catch {
        // Non-blocking fallback
      } finally {
        inFlightNewsRefresh.delete(lockKey);
      }
      return row;
    };

    if (!hasNews) {
      return await runOfferingRefresh();
    }
    void runOfferingRefresh();
    return item;
  }

  function setPublicCacheHeaders(res: Response): void {
    res.setHeader(
      "Cache-Control",
      "public, max-age=60, s-maxage=300, stale-while-revalidate=600",
    );
  }

  function listPublished(type: ContentEntityType) {
    return async (req: Request, res: Response): Promise<void> => {
      const filters = contentListQuerySchema.parse(req.query);
      const { items, total } = await listContentByType(db, type, {
        ...filters,
        status: "published",
      });
      setPublicCacheHeaders(res);
      sendSuccess(
        res,
        items.map((item) => SANITIZERS[type](item as never)),
        `Published ${type} list retrieved`,
        200,
        {
          page: filters.page,
          limit: filters.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / filters.limit)),
        },
      );
    };
  }

  function getPublished(type: ContentEntityType) {
    return async (req: Request, res: Response): Promise<void> => {
      const slug = slugSchema.parse(req.params.slug);
      const item = await getContentBySlug(db, type, slug, true);
      if (!item) {
        throw AppError.notFound(`Published ${type} '${slug}' not found`, "CONTENT_NOT_FOUND");
      }
      const freshItem = await ensureNewsFresh(type, item);
      setPublicCacheHeaders(res);
      sendSuccess(
        res,
        SANITIZERS[type](freshItem as never),
        `Published ${type} retrieved`,
      );
    };
  }

  return {
    listPublished,
    getPublished,
    async listBlogCategories(_req: Request, res: Response): Promise<void> {
      const items = await listBlogCategories(db);
      setPublicCacheHeaders(res);
      sendSuccess(res, items, "Published blog categories retrieved");
    },
    async getPublicConfig(req: Request, res: Response): Promise<void> {
      const key = siteConfigKeySchema.parse(req.params.key);
      const cfg = await getSiteConfig(db, key);
      setPublicCacheHeaders(res);
      sendSuccess(res, cfg?.payload ?? {}, "Public configuration retrieved");
    },
  };
}
