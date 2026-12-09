import type { Request, Response } from "express";
import type { DbManager } from "../../types/index.js";
import { AppError } from "../../utils/AppError.js";
import { sendSuccess } from "../../utils/apiResponse.js";
import {
  getContentBySlug,
  getSiteConfig,
  listBlogCategories,
  listContentByType,
  type BlogRow,
  type ContentEntityType,
  type OfferingRow,
  type ProviderRow,
  type SectorRow,
} from "../content/content.repository.js";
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
      setPublicCacheHeaders(res);
      sendSuccess(
        res,
        SANITIZERS[type](item as never),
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
