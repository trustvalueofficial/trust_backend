import type { DbExecutor } from "../../types/index.js";
import type { ContentStatus } from "./content.schemas.js";

export type ContentEntityType = "sector" | "blog" | "provider" | "offering";

export interface ListContentFilters {
  page: number;
  limit: number;
  status?: ContentStatus;
  sectorSlug?: string;
  providerSlug?: string;
  search?: string;
}

export interface SectorRow {
  id: string;
  slug: string;
  name: string;
  icon: string;
  description: string;
  status: ContentStatus;
  config: Record<string, unknown>;
  seo: Record<string, unknown>;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface BlogRow {
  id: string;
  slug: string;
  title: string;
  sector_slug: string | null;
  category_slug: string | null;
  summary: string;
  body: string;
  status: ContentStatus;
  author_name: string;
  read_time: string;
  metadata: Record<string, unknown>;
  seo: Record<string, unknown>;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProviderRow {
  id: string;
  slug: string;
  name: string;
  primary_sector_slug: string | null;
  status: ContentStatus;
  profile: Record<string, unknown>;
  seo: Record<string, unknown>;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface OfferingRow {
  id: string;
  slug: string;
  name: string;
  provider_slug: string;
  sector_slug: string;
  category_slug: string;
  status: ContentStatus;
  attributes: Record<string, unknown>;
  seo: Record<string, unknown>;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

const TABLE_BY_TYPE: Record<ContentEntityType, string> = {
  sector: "cms_sectors",
  blog: "cms_blogs",
  provider: "cms_providers",
  offering: "cms_offerings",
};

function buildWhere(
  type: ContentEntityType,
  filters: ListContentFilters,
): { whereSql: string; params: unknown[] } {
  const conds: string[] = [];
  const params: unknown[] = [];

  if (filters.status) {
    params.push(filters.status);
    conds.push(`status = $${params.length}`);
  }
  if (filters.sectorSlug) {
    const col =
      type === "sector"
        ? "slug"
        : type === "provider"
          ? "primary_sector_slug"
          : "sector_slug";
    params.push(filters.sectorSlug);
    conds.push(`${col} = $${params.length}`);
  }
  if (filters.providerSlug && type === "offering") {
    params.push(filters.providerSlug);
    conds.push(`provider_slug = $${params.length}`);
  }
  if (filters.search) {
    params.push(`%${filters.search}%`);
    const searchCol = type === "blog" ? "title" : "name";
    conds.push(`(${searchCol} ILIKE $${params.length} OR slug ILIKE $${params.length})`);
  }

  return {
    whereSql: conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "",
    params,
  };
}

export async function listContentByType<T extends object>(
  db: DbExecutor,
  type: ContentEntityType,
  filters: ListContentFilters,
): Promise<{ items: T[]; total: number }> {
  const table = TABLE_BY_TYPE[type];
  const { whereSql, params } = buildWhere(type, filters);

  const countRes = await db.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM ${table} ${whereSql}`,
    params,
  );
  const total = Number(countRes.rows[0]?.count ?? 0);

  const offset = (filters.page - 1) * filters.limit;
  params.push(filters.limit, offset);

  const dataRes = await db.query<T>(
    `SELECT * FROM ${table} ${whereSql}
     ORDER BY updated_at DESC, slug ASC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );

  return { items: dataRes.rows, total };
}

export async function getContentBySlug<T extends object>(
  db: DbExecutor,
  type: ContentEntityType,
  slug: string,
  publishedOnly = false,
): Promise<T | null> {
  const table = TABLE_BY_TYPE[type];
  const statusFilter = publishedOnly ? "AND status = 'published'" : "";
  const res = await db.query<T>(
    `SELECT * FROM ${table} WHERE slug = $1 ${statusFilter}`,
    [slug],
  );
  return res.rows[0] ?? null;
}

export async function upsertSector(
  db: DbExecutor,
  input: {
    slug: string;
    name: string;
    icon: string;
    description: string;
    status: ContentStatus;
    config: Record<string, unknown>;
    seo: Record<string, unknown>;
    actorId: string;
  },
): Promise<SectorRow> {
  const res = await db.query<SectorRow>(
    `INSERT INTO cms_sectors (slug, name, icon, description, status, config, seo, updated_by, published_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, CASE WHEN $5::varchar = 'published' THEN NOW() ELSE NULL END)
     ON CONFLICT (slug) DO UPDATE SET
       name = EXCLUDED.name,
       icon = EXCLUDED.icon,
       description = EXCLUDED.description,
       status = EXCLUDED.status,
       config = EXCLUDED.config,
       seo = EXCLUDED.seo,
       updated_by = EXCLUDED.updated_by,
       published_at = COALESCE(cms_sectors.published_at, EXCLUDED.published_at),
       updated_at = NOW()
     RETURNING *`,
    [
      input.slug,
      input.name,
      input.icon,
      input.description,
      input.status,
      JSON.stringify(input.config),
      JSON.stringify(input.seo),
      input.actorId,
    ],
  );
  return res.rows[0]!;
}

export async function upsertBlog(
  db: DbExecutor,
  input: {
    slug: string;
    title: string;
    sectorSlug?: string | null;
    categorySlug?: string | null;
    summary: string;
    body: string;
    status: ContentStatus;
    authorName: string;
    readTime: string;
    metadata: Record<string, unknown>;
    seo: Record<string, unknown>;
    actorId: string;
  },
): Promise<BlogRow> {
  const res = await db.query<BlogRow>(
    `INSERT INTO cms_blogs (
       slug, title, sector_slug, category_slug, summary, body, status,
       author_name, read_time, metadata, seo, author_user_id, updated_by, published_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12, $12,
       CASE WHEN $7::varchar = 'published' THEN NOW() ELSE NULL END
     )
     ON CONFLICT (slug) DO UPDATE SET
       title = EXCLUDED.title,
       sector_slug = EXCLUDED.sector_slug,
       category_slug = EXCLUDED.category_slug,
       summary = EXCLUDED.summary,
       body = EXCLUDED.body,
       status = EXCLUDED.status,
       author_name = EXCLUDED.author_name,
       read_time = EXCLUDED.read_time,
       metadata = EXCLUDED.metadata,
       seo = EXCLUDED.seo,
       updated_by = EXCLUDED.updated_by,
       published_at = COALESCE(cms_blogs.published_at, EXCLUDED.published_at),
       updated_at = NOW()
     RETURNING *`,
    [
      input.slug,
      input.title,
      input.sectorSlug ?? null,
      input.categorySlug ?? null,
      input.summary,
      input.body,
      input.status,
      input.authorName,
      input.readTime,
      JSON.stringify(input.metadata),
      JSON.stringify(input.seo),
      input.actorId,
    ],
  );
  return res.rows[0]!;
}

export async function upsertProvider(
  db: DbExecutor,
  input: {
    slug: string;
    name: string;
    primarySectorSlug?: string | null;
    status: ContentStatus;
    profile: Record<string, unknown>;
    seo: Record<string, unknown>;
    actorId: string;
  },
): Promise<ProviderRow> {
  const res = await db.query<ProviderRow>(
    `INSERT INTO cms_providers (
       slug, name, primary_sector_slug, status, profile, seo, updated_by, published_at
     ) VALUES (
       $1, $2, $3, $4, $5::jsonb, $6::jsonb, $7,
       CASE WHEN $4::varchar = 'published' THEN NOW() ELSE NULL END
     )
     ON CONFLICT (slug) DO UPDATE SET
       name = EXCLUDED.name,
       primary_sector_slug = EXCLUDED.primary_sector_slug,
       status = EXCLUDED.status,
       profile = EXCLUDED.profile,
       seo = EXCLUDED.seo,
       updated_by = EXCLUDED.updated_by,
       published_at = COALESCE(cms_providers.published_at, EXCLUDED.published_at),
       updated_at = NOW()
     RETURNING *`,
    [
      input.slug,
      input.name,
      input.primarySectorSlug ?? null,
      input.status,
      JSON.stringify(input.profile),
      JSON.stringify(input.seo),
      input.actorId,
    ],
  );
  return res.rows[0]!;
}

export async function upsertOffering(
  db: DbExecutor,
  input: {
    slug: string;
    name: string;
    providerSlug: string;
    sectorSlug: string;
    categorySlug: string;
    status: ContentStatus;
    attributes: Record<string, unknown>;
    seo: Record<string, unknown>;
    actorId: string;
  },
): Promise<OfferingRow> {
  const res = await db.query<OfferingRow>(
    `INSERT INTO cms_offerings (
       slug, name, provider_slug, sector_slug, category_slug, status, attributes, seo, updated_by, published_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9,
       CASE WHEN $6::varchar = 'published' THEN NOW() ELSE NULL END
     )
     ON CONFLICT (slug) DO UPDATE SET
       name = EXCLUDED.name,
       provider_slug = EXCLUDED.provider_slug,
       sector_slug = EXCLUDED.sector_slug,
       category_slug = EXCLUDED.category_slug,
       status = EXCLUDED.status,
       attributes = EXCLUDED.attributes,
       seo = EXCLUDED.seo,
       updated_by = EXCLUDED.updated_by,
       published_at = COALESCE(cms_offerings.published_at, EXCLUDED.published_at),
       updated_at = NOW()
     RETURNING *`,
    [
      input.slug,
      input.name,
      input.providerSlug,
      input.sectorSlug,
      input.categorySlug,
      input.status,
      JSON.stringify(input.attributes),
      JSON.stringify(input.seo),
      input.actorId,
    ],
  );
  return res.rows[0]!;
}

export async function updateContentStatus(
  db: DbExecutor,
  type: ContentEntityType,
  slug: string,
  status: ContentStatus,
  actorId: string,
): Promise<Record<string, unknown> | null> {
  const table = TABLE_BY_TYPE[type];
  const res = await db.query<Record<string, unknown>>(
    `UPDATE ${table}
     SET status = $2,
         updated_by = $3,
         published_at = CASE WHEN $2::varchar = 'published' AND published_at IS NULL THEN NOW() ELSE published_at END,
         updated_at = NOW()
     WHERE slug = $1
     RETURNING *`,
    [slug, status, actorId],
  );
  return res.rows[0] ?? null;
}

export async function deleteContentBySlug(
  db: DbExecutor,
  type: ContentEntityType,
  slug: string,
): Promise<boolean> {
  const table = TABLE_BY_TYPE[type];
  const res = await db.query(`DELETE FROM ${table} WHERE slug = $1`, [slug]);
  return (res.rowCount ?? 0) > 0;
}
