import { randomUUID } from "node:crypto";
import { parseJsonColumn } from "../../database/dialect.js";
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

function normalizeContentRow<T extends Record<string, unknown>>(row: T): T {
  const copy: Record<string, unknown> = { ...row };
  for (const key of ["config", "seo", "metadata", "profile", "attributes"]) {
    if (key in copy) {
      copy[key] = parseJsonColumn(copy[key]);
    }
  }
  return copy as T;
}

function buildWhere(
  db: DbExecutor,
  type: ContentEntityType,
  filters: ListContentFilters,
): { whereSql: string; params: unknown[] } {
  const isMysql = db.dialect === "mysql";
  const ph = (idx: number) => (isMysql ? "?" : `$${idx}`);

  const conds: string[] = [];
  const params: unknown[] = [];

  if (filters.status) {
    params.push(filters.status);
    conds.push(`status = ${ph(params.length)}`);
  }
  if (filters.sectorSlug) {
    const col =
      type === "sector"
        ? "slug"
        : type === "provider"
          ? "primary_sector_slug"
          : "sector_slug";
    params.push(filters.sectorSlug);
    conds.push(`${col} = ${ph(params.length)}`);
  }
  if (filters.providerSlug && type === "offering") {
    params.push(filters.providerSlug);
    conds.push(`provider_slug = ${ph(params.length)}`);
  }
  if (filters.search) {
    const searchCol = type === "blog" ? "title" : "name";
    if (isMysql) {
      params.push(`%${filters.search}%`, `%${filters.search}%`);
      conds.push(
        `(LOWER(${searchCol}) LIKE LOWER(?) OR LOWER(slug) LIKE LOWER(?))`,
      );
    } else {
      params.push(`%${filters.search}%`);
      conds.push(`(${searchCol} ILIKE $${params.length} OR slug ILIKE $${params.length})`);
    }
  }

  return {
    whereSql: conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "",
    params,
  };
}

export async function listContentByType<T extends Record<string, unknown>>(
  db: DbExecutor,
  type: ContentEntityType,
  filters: ListContentFilters,
): Promise<{ items: T[]; total: number }> {
  const isMysql = db.dialect === "mysql";
  const ph = (idx: number) => (isMysql ? "?" : `$${idx}`);
  const table = TABLE_BY_TYPE[type];
  const { whereSql, params } = buildWhere(db, type, filters);

  const offset = (filters.page - 1) * filters.limit;
  const dataParams = [...params, filters.limit, offset];

  const [countRes, dataRes] = await Promise.all([
    db.query<{ count: string | number }>(
      `SELECT ${isMysql ? "COUNT(*)" : "COUNT(*)::text"} AS count FROM ${table} ${whereSql}`,
      params,
    ),
    db.query<T>(
      `SELECT * FROM ${table} ${whereSql}
       ORDER BY updated_at DESC, slug ASC
       LIMIT ${ph(params.length + 1)} OFFSET ${ph(params.length + 2)}`,
      dataParams,
    ),
  ]);

  const total = Number(countRes.rows[0]?.count ?? 0);

  return { items: dataRes.rows.map(normalizeContentRow), total };
}

export async function getContentBySlug<T extends Record<string, unknown>>(
  db: DbExecutor,
  type: ContentEntityType,
  slug: string,
  publishedOnly = false,
): Promise<T | null> {
  const table = TABLE_BY_TYPE[type];
  const statusFilter = publishedOnly ? "AND status = 'published'" : "";
  const res = await db.query<T>(
    db.dialect === "mysql"
      ? `SELECT * FROM ${table} WHERE slug = ? ${statusFilter}`
      : `SELECT * FROM ${table} WHERE slug = $1 ${statusFilter}`,
    [slug],
  );
  const row = res.rows[0];
  return row ? normalizeContentRow(row) : null;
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
  if (db.dialect === "mysql") {
    const id = randomUUID();
    await db.query(
      `INSERT INTO cms_sectors (
         id, slug, name, icon, description, status, config, seo, updated_by, published_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'published' THEN NOW(6) ELSE NULL END)
       ON DUPLICATE KEY UPDATE
         name = VALUES(name),
         icon = VALUES(icon),
         description = VALUES(description),
         status = VALUES(status),
         config = VALUES(config),
         seo = VALUES(seo),
         updated_by = VALUES(updated_by),
         published_at = COALESCE(published_at, VALUES(published_at)),
         updated_at = NOW(6)`,
      [
        id,
        input.slug,
        input.name,
        input.icon,
        input.description,
        input.status,
        JSON.stringify(input.config),
        JSON.stringify(input.seo),
        input.actorId,
        input.status,
      ],
    );
    const saved = await getContentBySlug<SectorRow & Record<string, unknown>>(
      db,
      "sector",
      input.slug,
    );
    return saved!;
  }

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
  return normalizeContentRow(res.rows[0]! as SectorRow & Record<string, unknown>);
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
  if (db.dialect === "mysql") {
    const id = randomUUID();
    await db.query(
      `INSERT INTO cms_blogs (
         id, slug, title, sector_slug, category_slug, summary, body, status,
         author_name, read_time, metadata, seo, author_user_id, updated_by, published_at
       ) VALUES (
         ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
         CASE WHEN ? = 'published' THEN NOW(6) ELSE NULL END
       )
       ON DUPLICATE KEY UPDATE
         title = VALUES(title),
         sector_slug = VALUES(sector_slug),
         category_slug = VALUES(category_slug),
         summary = VALUES(summary),
         body = VALUES(body),
         status = VALUES(status),
         author_name = VALUES(author_name),
         read_time = VALUES(read_time),
         metadata = VALUES(metadata),
         seo = VALUES(seo),
         updated_by = VALUES(updated_by),
         published_at = COALESCE(published_at, VALUES(published_at)),
         updated_at = NOW(6)`,
      [
        id,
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
        input.actorId,
        input.status,
      ],
    );
    const saved = await getContentBySlug<BlogRow & Record<string, unknown>>(
      db,
      "blog",
      input.slug,
    );
    return saved!;
  }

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
  return normalizeContentRow(res.rows[0]! as BlogRow & Record<string, unknown>);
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
  if (db.dialect === "mysql") {
    const id = randomUUID();
    await db.query(
      `INSERT INTO cms_providers (
         id, slug, name, primary_sector_slug, status, profile, seo, updated_by, published_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'published' THEN NOW(6) ELSE NULL END)
       ON DUPLICATE KEY UPDATE
         name = VALUES(name),
         primary_sector_slug = VALUES(primary_sector_slug),
         status = VALUES(status),
         profile = VALUES(profile),
         seo = VALUES(seo),
         updated_by = VALUES(updated_by),
         published_at = COALESCE(published_at, VALUES(published_at)),
         updated_at = NOW(6)`,
      [
        id,
        input.slug,
        input.name,
        input.primarySectorSlug ?? null,
        input.status,
        JSON.stringify(input.profile),
        JSON.stringify(input.seo),
        input.actorId,
        input.status,
      ],
    );
    const saved = await getContentBySlug<ProviderRow & Record<string, unknown>>(
      db,
      "provider",
      input.slug,
    );
    return saved!;
  }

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
  return normalizeContentRow(res.rows[0]! as ProviderRow & Record<string, unknown>);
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
  if (db.dialect === "mysql") {
    const id = randomUUID();
    await db.query(
      `INSERT INTO cms_offerings (
         id, slug, name, provider_slug, sector_slug, category_slug, status, attributes, seo, updated_by, published_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'published' THEN NOW(6) ELSE NULL END)
       ON DUPLICATE KEY UPDATE
         name = VALUES(name),
         provider_slug = VALUES(provider_slug),
         sector_slug = VALUES(sector_slug),
         category_slug = VALUES(category_slug),
         status = VALUES(status),
         attributes = VALUES(attributes),
         seo = VALUES(seo),
         updated_by = VALUES(updated_by),
         published_at = COALESCE(published_at, VALUES(published_at)),
         updated_at = NOW(6)`,
      [
        id,
        input.slug,
        input.name,
        input.providerSlug,
        input.sectorSlug,
        input.categorySlug,
        input.status,
        JSON.stringify(input.attributes),
        JSON.stringify(input.seo),
        input.actorId,
        input.status,
      ],
    );
    const saved = await getContentBySlug<OfferingRow & Record<string, unknown>>(
      db,
      "offering",
      input.slug,
    );
    return saved!;
  }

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
  return normalizeContentRow(res.rows[0]! as OfferingRow & Record<string, unknown>);
}

export async function updateContentStatus(
  db: DbExecutor,
  type: ContentEntityType,
  slug: string,
  status: ContentStatus,
  actorId: string,
): Promise<Record<string, unknown> | null> {
  const table = TABLE_BY_TYPE[type];
  if (db.dialect === "mysql") {
    const res = await db.query(
      `UPDATE ${table}
       SET status = ?,
           updated_by = ?,
           published_at = CASE WHEN ? = 'published' AND published_at IS NULL THEN NOW(6) ELSE published_at END,
           updated_at = NOW(6)
       WHERE slug = ?`,
      [status, actorId, status, slug],
    );
    if ((res.rowCount ?? 0) === 0) return null;
    return getContentBySlug(db, type, slug);
  }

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
  const row = res.rows[0];
  return row ? normalizeContentRow(row) : null;
}

export async function deleteContentBySlug(
  db: DbExecutor,
  type: ContentEntityType,
  slug: string,
): Promise<boolean> {
  const table = TABLE_BY_TYPE[type];
  const res = await db.query(
    db.dialect === "mysql"
      ? `DELETE FROM ${table} WHERE slug = ?`
      : `DELETE FROM ${table} WHERE slug = $1`,
    [slug],
  );
  return (res.rowCount ?? 0) > 0;
}

export interface BlogCategoryRow {
  id: string;
  slug: string;
  name: string;
  sector_slug: string | null;
  description: string;
  hero_title: string;
  badge: string;
  seo_title: string;
  seo_description: string;
  updated_at: string;
}

export async function listBlogCategories(db: DbExecutor): Promise<BlogCategoryRow[]> {
  const res = await db.query<BlogCategoryRow>(
    "SELECT * FROM cms_blog_categories ORDER BY name ASC",
  );
  return res.rows;
}

export async function upsertBlogCategory(
  db: DbExecutor,
  input: {
    slug: string;
    name: string;
    sectorSlug?: string | null;
    description: string;
    heroTitle: string;
    badge: string;
    seoTitle: string;
    seoDescription: string;
    actorId: string;
  },
): Promise<BlogCategoryRow> {
  if (db.dialect === "mysql") {
    await db.query(
      `INSERT INTO cms_blog_categories (
         id, slug, name, sector_slug, description, hero_title, badge, seo_title, seo_description, updated_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         name = VALUES(name),
         sector_slug = VALUES(sector_slug),
         description = VALUES(description),
         hero_title = VALUES(hero_title),
         badge = VALUES(badge),
         seo_title = VALUES(seo_title),
         seo_description = VALUES(seo_description),
         updated_by = VALUES(updated_by),
         updated_at = NOW(6)`,
      [
        randomUUID(),
        input.slug,
        input.name,
        input.sectorSlug ?? null,
        input.description,
        input.heroTitle,
        input.badge,
        input.seoTitle,
        input.seoDescription,
        input.actorId,
      ],
    );
    const res = await db.query<BlogCategoryRow>(
      "SELECT * FROM cms_blog_categories WHERE slug = ?",
      [input.slug],
    );
    return res.rows[0]!;
  }

  const res = await db.query<BlogCategoryRow>(
    `INSERT INTO cms_blog_categories (
       slug, name, sector_slug, description, hero_title, badge, seo_title, seo_description, updated_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (slug) DO UPDATE SET
       name = EXCLUDED.name,
       sector_slug = EXCLUDED.sector_slug,
       description = EXCLUDED.description,
       hero_title = EXCLUDED.hero_title,
       badge = EXCLUDED.badge,
       seo_title = EXCLUDED.seo_title,
       seo_description = EXCLUDED.seo_description,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()
     RETURNING *`,
    [
      input.slug,
      input.name,
      input.sectorSlug ?? null,
      input.description,
      input.heroTitle,
      input.badge,
      input.seoTitle,
      input.seoDescription,
      input.actorId,
    ],
  );
  return res.rows[0]!;
}

export async function getSiteConfig(
  db: DbExecutor,
  configKey: string,
): Promise<{ config_key: string; payload: Record<string, unknown>; updated_at: string } | null> {
  const res = await db.query<{
    config_key: string;
    payload: unknown;
    updated_at: string;
  }>(
    db.dialect === "mysql"
      ? "SELECT config_key, payload, updated_at FROM cms_site_configs WHERE config_key = ?"
      : "SELECT config_key, payload, updated_at FROM cms_site_configs WHERE config_key = $1",
    [configKey],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    config_key: row.config_key,
    payload: parseJsonColumn(row.payload),
    updated_at: row.updated_at,
  };
}

export async function upsertSiteConfig(
  db: DbExecutor,
  configKey: string,
  payload: Record<string, unknown>,
  actorId: string,
): Promise<{ config_key: string; payload: Record<string, unknown>; updated_at: string }> {
  if (db.dialect === "mysql") {
    await db.query(
      `INSERT INTO cms_site_configs (config_key, payload, updated_by)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE
         payload = VALUES(payload),
         updated_by = VALUES(updated_by),
         updated_at = NOW(6)`,
      [configKey, JSON.stringify(payload), actorId],
    );
    return (await getSiteConfig(db, configKey))!;
  }

  const res = await db.query<{
    config_key: string;
    payload: unknown;
    updated_at: string;
  }>(
    `INSERT INTO cms_site_configs (config_key, payload, updated_by)
     VALUES ($1, $2::jsonb, $3)
     ON CONFLICT (config_key) DO UPDATE SET
       payload = EXCLUDED.payload,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()
     RETURNING config_key, payload, updated_at`,
    [configKey, JSON.stringify(payload), actorId],
  );
  return {
    config_key: res.rows[0]!.config_key,
    payload: parseJsonColumn(res.rows[0]!.payload),
    updated_at: res.rows[0]!.updated_at,
  };
}
