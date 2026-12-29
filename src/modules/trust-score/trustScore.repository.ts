import { randomUUID } from "node:crypto";
import { formatDbDate, parseJsonColumn } from "../../database/dialect.js";
import type { DbExecutor } from "../../types/index.js";
import type { Evidence, ParamDef, PeerContext } from "./engine/index.js";
import type { LegalStatus, SourcePolicy, SourceTier } from "./engine/ingest.js";
import { loadBuiltInRegistries, toParamDefs } from "./registry/registryLoader.js";

export interface TrustEntityRow {
  id: string;
  slug: string;
  name: string;
  level: "BRAND" | "PRODUCT" | "CATEGORY" | "ORG";
  industry: string;
  parent_id: string | null;
  google_place_id: string | null;
  website_url: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface TrustReviewRow {
  id: string;
  entity_id: string;
  user_id: string | null;
  source_id: string;
  external_id: string | null;
  author_ref: string;
  author_hash: string;
  rating: number | null;
  body: string;
  body_hash: string;
  source_url: string | null;
  verification: "EMAIL" | "PHONE" | "ID" | "POLICY" | "EXTERNAL";
  authenticity: number | null;
  auth_flags: string[];
  status: "PENDING" | "VISIBLE" | "FILTERED" | "QUARANTINED";
  observed_at: string;
  created_at: string;
}

export interface TrustSnapshotRow {
  id: string;
  entity_id: string;
  score: number | null;
  confidence: "HIGH" | "MEDIUM" | "LOW";
  coverage: number;
  trend: "IMPROVING" | "STABLE" | "DECLINING" | "INSUFFICIENT";
  drivers: Array<{ paramId: string; effect: number }>;
  missing_critical: string[];
  params_breakdown: unknown[];
  versions: Record<string, unknown>;
  as_of: string;
  created_at: string;
}

export interface TrustCalibrationRow {
  id: string;
  review_id: string | null;
  entity_id: string | null;
  is_fake: boolean;
  labeled_claims: Array<{ paramId: string; value: number }>;
  predicted_a: number | null;
  predicted_econf: number | null;
  notes: string;
  created_at: string;
}

export const DEFAULT_SOURCE_POLICIES: SourcePolicy[] = [
  {
    sourceId: "tv:reviews",
    tier: "FIRST_PARTY_USER",
    legalStatus: "APPROVED",
    allowStorage: true,
    attributionRequired: false,
    baseV: 0.7,
    baseSR: 0.8,
    maxA: 1.0,
    platformBias: 0,
  },
  {
    sourceId: "google_places",
    tier: "LICENSED_API",
    legalStatus: "DISPLAY_ONLY",
    allowStorage: false,
    attributionRequired: true,
    baseV: 0.4,
    baseSR: 0.6,
    maxA: 0.8,
    platformBias: 0,
  },
  {
    sourceId: "brand_business_profile",
    tier: "BRAND_CONNECTED",
    legalStatus: "PENDING_LEGAL",
    allowStorage: true,
    attributionRequired: true,
    baseV: 0.5,
    baseSR: 0.7,
    maxA: 0.85,
    platformBias: 0,
  },
  {
    sourceId: "reddit",
    tier: "PUBLIC_DATASET",
    legalStatus: "APPROVED",
    allowStorage: true,
    attributionRequired: true,
    baseV: 0.4,
    baseSR: 0.55,
    maxA: 0.75,
    platformBias: 0,
  },
  {
    sourceId: "web_pages",
    tier: "OFFICIAL_SPEC",
    legalStatus: "APPROVED",
    allowStorage: true,
    attributionRequired: true,
    baseV: 0.55,
    baseSR: 0.65,
    maxA: 0.85,
    platformBias: 0,
  },
  {
    sourceId: "regulator_open_data",
    tier: "PUBLIC_DATASET",
    legalStatus: "APPROVED",
    allowStorage: true,
    attributionRequired: true,
    baseV: 1.0,
    baseSR: 1.0,
    maxA: 1.0,
    platformBias: 0,
  },
];

function parseJsonValue<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === "string") {
    if (!raw.trim()) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }
  return raw as T;
}

export async function seedTrustScoreDefaults(db: DbExecutor): Promise<void> {
  const isMysql = db.dialect === "mysql";
  const registries = loadBuiltInRegistries();

  for (const reg of registries) {
    const industry = reg.industry || "universal";
    for (const p of reg.params) {
      if (isMysql) {
        await db.query(
          `INSERT INTO trust_parameters (param_id, version, industry, ontology_version, definition, status)
           VALUES (?, ?, ?, ?, ?, 'active')
           ON DUPLICATE KEY UPDATE
             industry = VALUES(industry),
             ontology_version = VALUES(ontology_version),
             definition = VALUES(definition),
             status = 'active'`,
          [p.paramId, reg.ontologyVersion, industry, reg.ontologyVersion, JSON.stringify(p)],
        );
      } else {
        await db.query(
          `INSERT INTO trust_parameters (param_id, version, industry, ontology_version, definition, status)
           VALUES ($1, $2, $3, $4, $5::jsonb, 'active')
           ON CONFLICT (param_id, version) DO UPDATE SET
             industry = EXCLUDED.industry,
             ontology_version = EXCLUDED.ontology_version,
             definition = EXCLUDED.definition,
             status = 'active'`,
          [p.paramId, reg.ontologyVersion, industry, reg.ontologyVersion, JSON.stringify(p)],
        );
      }
    }
  }

  for (const pol of DEFAULT_SOURCE_POLICIES) {
    if (isMysql) {
      await db.query(
        `INSERT IGNORE INTO trust_source_policies (
           source_id, tier, legal_status, allow_storage, attribution_required,
           base_v, base_sr, max_a, platform_bias, config
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')`,
        [
          pol.sourceId,
          pol.tier,
          pol.legalStatus,
          pol.allowStorage ? 1 : 0,
          pol.attributionRequired ? 1 : 0,
          pol.baseV,
          pol.baseSR,
          pol.maxA,
          pol.platformBias,
        ],
      );
    } else {
      await db.query(
        `INSERT INTO trust_source_policies (
           source_id, tier, legal_status, allow_storage, attribution_required,
           base_v, base_sr, max_a, platform_bias, config
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, '{}'::jsonb)
         ON CONFLICT (source_id) DO NOTHING`,
        [
          pol.sourceId,
          pol.tier,
          pol.legalStatus,
          pol.allowStorage,
          pol.attributionRequired,
          pol.baseV,
          pol.baseSR,
          pol.maxA,
          pol.platformBias,
        ],
      );
    }
  }
}

export async function listSourcePolicies(db: DbExecutor): Promise<SourcePolicy[]> {
  const res = await db.query<{
    source_id: string;
    tier: SourceTier;
    legal_status: LegalStatus;
    allow_storage: boolean | number;
    attribution_required: boolean | number;
    base_v: number;
    base_sr: number;
    max_a: number;
    platform_bias: number;
  }>("SELECT * FROM trust_source_policies ORDER BY source_id ASC");

  if (res.rows.length === 0) {
    return DEFAULT_SOURCE_POLICIES;
  }

  return res.rows.map((r) => ({
    sourceId: r.source_id,
    tier: r.tier,
    legalStatus: r.legal_status,
    allowStorage: Boolean(r.allow_storage),
    attributionRequired: Boolean(r.attribution_required),
    baseV: Number(r.base_v),
    baseSR: Number(r.base_sr),
    maxA: Number(r.max_a),
    platformBias: Number(r.platform_bias),
  }));
}

export async function updateSourcePolicy(
  db: DbExecutor,
  sourceId: string,
  patch: {
    legalStatus: LegalStatus;
    allowStorage?: boolean;
    baseV?: number;
    baseSR?: number;
    maxA?: number;
    platformBias?: number;
  },
): Promise<SourcePolicy | null> {
  const existing = (await listSourcePolicies(db)).find((p) => p.sourceId === sourceId);
  if (!existing) return null;

  const updated: SourcePolicy = {
    ...existing,
    legalStatus: patch.legalStatus,
    allowStorage: patch.allowStorage ?? existing.allowStorage,
    baseV: patch.baseV ?? existing.baseV,
    baseSR: patch.baseSR ?? existing.baseSR,
    maxA: patch.maxA ?? existing.maxA,
    platformBias: patch.platformBias ?? existing.platformBias,
  };

  if (db.dialect === "mysql") {
    await db.query(
      `UPDATE trust_source_policies
       SET legal_status = ?, allow_storage = ?, base_v = ?, base_sr = ?, max_a = ?, platform_bias = ?
       WHERE source_id = ?`,
      [
        updated.legalStatus,
        updated.allowStorage ? 1 : 0,
        updated.baseV,
        updated.baseSR,
        updated.maxA,
        updated.platformBias,
        sourceId,
      ],
    );
  } else {
    await db.query(
      `UPDATE trust_source_policies
       SET legal_status = $1, allow_storage = $2, base_v = $3, base_sr = $4, max_a = $5, platform_bias = $6, updated_at = NOW()
       WHERE source_id = $7`,
      [
        updated.legalStatus,
        updated.allowStorage,
        updated.baseV,
        updated.baseSR,
        updated.maxA,
        updated.platformBias,
        sourceId,
      ],
    );
  }
  return updated;
}

export async function upsertEntity(
  db: DbExecutor,
  input: {
    slug: string;
    name: string;
    level: "BRAND" | "PRODUCT" | "CATEGORY" | "ORG";
    industry: string;
    parentId?: string | null;
    googlePlaceId?: string | null;
    websiteUrl?: string | null;
    aliases?: string[];
    metadata: Record<string, unknown>;
  },
): Promise<TrustEntityRow> {
  const isMysql = db.dialect === "mysql";
  if (isMysql) {
    const id = randomUUID();
    await db.query(
      `INSERT INTO trust_entities (id, slug, name, level, industry, parent_id, google_place_id, website_url, metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         name = VALUES(name),
         level = VALUES(level),
         industry = VALUES(industry),
         parent_id = COALESCE(VALUES(parent_id), parent_id),
         google_place_id = COALESCE(VALUES(google_place_id), google_place_id),
         website_url = COALESCE(VALUES(website_url), website_url),
         metadata = VALUES(metadata),
         updated_at = NOW(6)`,
      [
        id,
        input.slug,
        input.name,
        input.level,
        input.industry,
        input.parentId ?? null,
        input.googlePlaceId ?? null,
        input.websiteUrl ?? null,
        JSON.stringify(input.metadata),
      ],
    );
  } else {
    await db.query(
      `INSERT INTO trust_entities (slug, name, level, industry, parent_id, google_place_id, website_url, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       ON CONFLICT (slug) DO UPDATE SET
         name = EXCLUDED.name,
         level = EXCLUDED.level,
         industry = EXCLUDED.industry,
         parent_id = COALESCE(EXCLUDED.parent_id, trust_entities.parent_id),
         google_place_id = COALESCE(EXCLUDED.google_place_id, trust_entities.google_place_id),
         website_url = COALESCE(EXCLUDED.website_url, trust_entities.website_url),
         metadata = EXCLUDED.metadata,
         updated_at = NOW()`,
      [
        input.slug,
        input.name,
        input.level,
        input.industry,
        input.parentId ?? null,
        input.googlePlaceId ?? null,
        input.websiteUrl ?? null,
        JSON.stringify(input.metadata),
      ],
    );
  }

  const entity = (await getEntityBySlug(db, input.slug))!;
  const allAliases = Array.from(new Set([input.name, ...(input.aliases ?? [])].map((a) => a.trim()).filter(Boolean)));

  for (const alias of allAliases) {
    if (isMysql) {
      await db.query(
        "INSERT IGNORE INTO trust_entity_aliases (id, entity_id, alias) VALUES (?, ?, ?)",
        [randomUUID(), entity.id, alias],
      );
    } else {
      await db.query(
        "INSERT INTO trust_entity_aliases (entity_id, alias) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        [entity.id, alias],
      );
    }
  }

  return entity;
}

export async function getEntityById(
  db: DbExecutor,
  id: string,
): Promise<TrustEntityRow | null> {
  const res = await db.query<TrustEntityRow>(
    db.dialect === "mysql"
      ? "SELECT * FROM trust_entities WHERE id = ?"
      : "SELECT * FROM trust_entities WHERE id = $1",
    [id],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    ...row,
    metadata: parseJsonColumn(row.metadata),
  };
}

export async function linkEntityParent(
  db: DbExecutor,
  entityId: string,
  parentId: string,
): Promise<void> {
  if (db.dialect === "mysql") {
    await db.query(
      "UPDATE trust_entities SET parent_id = ?, updated_at = NOW(6) WHERE id = ?",
      [parentId, entityId],
    );
  } else {
    await db.query(
      "UPDATE trust_entities SET parent_id = $1, updated_at = NOW() WHERE id = $2",
      [parentId, entityId],
    );
  }
}

export async function getEntityBySlug(
  db: DbExecutor,
  slug: string,
): Promise<TrustEntityRow | null> {
  const res = await db.query<TrustEntityRow>(
    db.dialect === "mysql"
      ? "SELECT * FROM trust_entities WHERE slug = ?"
      : "SELECT * FROM trust_entities WHERE slug = $1",
    [slug],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    ...row,
    metadata: parseJsonColumn(row.metadata),
  };
}

export async function getActiveParamsForIndustry(
  db: DbExecutor,
  industry: string,
): Promise<ParamDef[]> {
  const isMysql = db.dialect === "mysql";
  const targets = industry === "universal" ? ["universal"] : [industry, "universal"];

  const res = await db.query<{ industry: string; definition: unknown }>(
    isMysql
      ? `SELECT industry, definition FROM trust_parameters
         WHERE status = 'active' AND industry IN (${targets.map(() => "?").join(",")})`
      : `SELECT industry, definition FROM trust_parameters
         WHERE status = 'active' AND industry = ANY($1::varchar[])`,
    isMysql ? targets : [targets],
  );

  if (res.rows.length > 0) {
    const byId = new Map<string, ParamDef>();
    for (const row of res.rows) {
      const def = parseJsonValue<ParamDef | null>(row.definition, null);
      if (def) byId.set(def.paramId, def);
    }
    return [...byId.values()];
  }

  // Built-in file fallback when DB seed hasn't populated trust_parameters yet
  const registries = loadBuiltInRegistries().filter((r) => targets.includes(r.industry || "universal"));
  return registries.flatMap(toParamDefs);
}

export async function collectReviewAuthSignals(
  db: DbExecutor,
  args: {
    entityId: string;
    userId: string | null;
    body: string;
    bodyHash: string;
    authorHash: string;
    asOf: Date;
  },
): Promise<{
  exactDuplicates: number;
  nearDuplicateSim: number;
  accountAgeDays: number;
  userReviewsLast24h: number;
  entityReviewsLastHourZ: number;
  sharedDeviceUsers: number;
}> {
  const isMysql = db.dialect === "mysql";
  const dayAgo = formatDbDate(db.dialect, new Date(args.asOf.getTime() - 864e5));
  const hourAgo = formatDbDate(db.dialect, new Date(args.asOf.getTime() - 3600_000));

  const hasBody = args.body.trim().length > 0;
  let exactDuplicates = 0;
  if (hasBody) {
    const dupRes = await db.query<{ count: string | number }>(
      isMysql
        ? "SELECT COUNT(*) AS count FROM trust_reviews WHERE body_hash = ?"
        : "SELECT COUNT(*)::text AS count FROM trust_reviews WHERE body_hash = $1",
      [args.bodyHash],
    );
    exactDuplicates = Number(dupRes.rows[0]?.count ?? 0);
  }

  let accountAgeDays = 30;
  let userReviewsLast24h = 0;

  if (args.userId) {
    const userRes = await db.query<{ created_at: string }>(
      isMysql ? "SELECT created_at FROM users WHERE id = ?" : "SELECT created_at FROM users WHERE id = $1",
      [args.userId],
    );
    const createdStr = userRes.rows[0]?.created_at;
    if (createdStr) {
      accountAgeDays = Math.max(
        0,
        (args.asOf.getTime() - new Date(createdStr).getTime()) / 864e5,
      );
    }

    const recentUserRes = await db.query<{ count: string | number }>(
      isMysql
        ? "SELECT COUNT(*) AS count FROM trust_reviews WHERE user_id = ? AND created_at >= ?"
        : "SELECT COUNT(*)::text AS count FROM trust_reviews WHERE user_id = $1 AND created_at >= $2::timestamptz",
      [args.userId, dayAgo],
    );
    userReviewsLast24h = Number(recentUserRes.rows[0]?.count ?? 0);
  } else if (args.authorHash) {
    const recentAnonRes = await db.query<{ count: string | number }>(
      isMysql
        ? "SELECT COUNT(*) AS count FROM trust_reviews WHERE author_hash = ? AND created_at >= ?"
        : "SELECT COUNT(*)::text AS count FROM trust_reviews WHERE author_hash = $1 AND created_at >= $2::timestamptz",
      [args.authorHash, dayAgo],
    );
    userReviewsLast24h = Number(recentAnonRes.rows[0]?.count ?? 0);
  }

  const hourEntityRes = await db.query<{ count: string | number }>(
    isMysql
      ? "SELECT COUNT(*) AS count FROM trust_reviews WHERE entity_id = ? AND created_at >= ?"
      : "SELECT COUNT(*)::text AS count FROM trust_reviews WHERE entity_id = $1 AND created_at >= $2::timestamptz",
    [args.entityId, hourAgo],
  );
  const hourCount = Number(hourEntityRes.rows[0]?.count ?? 0);
  const entityReviewsLastHourZ = hourCount > 5 ? (hourCount - 2) / 2 : 0;

  let nearDuplicateSim = 0;
  if (!isMysql && hasBody) {
    try {
      const simRes = await db.query<{ sim: number }>(
        `SELECT COALESCE(MAX(similarity(body, $1)), 0) AS sim
         FROM trust_reviews WHERE entity_id = $2`,
        [args.body, args.entityId],
      );
      nearDuplicateSim = Number(simRes.rows[0]?.sim ?? 0);
    } catch {
      nearDuplicateSim = 0;
    }
  }

  return {
    exactDuplicates,
    nearDuplicateSim,
    accountAgeDays,
    userReviewsLast24h,
    entityReviewsLastHourZ,
    sharedDeviceUsers: args.authorHash ? 1 : 0,
  };
}

export async function insertReviewAndEvidence(
  db: DbExecutor,
  args: {
    entityId: string;
    userId: string | null;
    sourceId: string;
    externalId: string | null;
    authorRef: string;
    authorHash: string;
    rating: number | null;
    body: string;
    bodyHash: string;
    sourceUrl: string | null;
    verification: "EMAIL" | "PHONE" | "ID" | "POLICY" | "EXTERNAL";
    authenticity: number;
    authFlags: string[];
    status: "VISIBLE" | "FILTERED" | "QUARANTINED";
    observedAt: Date;
    evidenceRows: Array<{
      paramId: string;
      paramVersion: string;
      value: number;
      sourceType: "REGULATOR" | "CUSTOMER" | "COMPANY" | "INDEPENDENT" | "TRANSACTION";
      sourceKey: string;
      signals: Record<string, unknown>;
      extractorVersion: string;
    }>;
  },
): Promise<{ reviewId: string; inserted: boolean }> {
  const isMysql = db.dialect === "mysql";
  const reviewId = randomUUID();
  const obsStr = formatDbDate(db.dialect, args.observedAt);

  if (args.externalId) {
    const existsRes = await db.query<{ id: string }>(
      isMysql
        ? "SELECT id FROM trust_reviews WHERE source_id = ? AND external_id = ?"
        : "SELECT id FROM trust_reviews WHERE source_id = $1 AND external_id = $2",
      [args.sourceId, args.externalId],
    );
    if (existsRes.rows.length > 0) {
      return { reviewId: existsRes.rows[0]!.id, inserted: false };
    }
  }

  if (isMysql) {
    await db.query(
      `INSERT INTO trust_reviews (
         id, entity_id, user_id, source_id, external_id, author_ref, author_hash,
         rating, body, body_hash, source_url, verification, authenticity, auth_flags, status, observed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        reviewId,
        args.entityId,
        args.userId,
        args.sourceId,
        args.externalId,
        args.authorRef,
        args.authorHash,
        args.rating,
        args.body,
        args.bodyHash,
        args.sourceUrl,
        args.verification,
        args.authenticity,
        JSON.stringify(args.authFlags),
        args.status,
        obsStr,
      ],
    );
  } else {
    await db.query(
      `INSERT INTO trust_reviews (
         id, entity_id, user_id, source_id, external_id, author_ref, author_hash,
         rating, body, body_hash, source_url, verification, authenticity, auth_flags, status, observed_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::text[], $15, $16::timestamptz)`,
      [
        reviewId,
        args.entityId,
        args.userId,
        args.sourceId,
        args.externalId,
        args.authorRef,
        args.authorHash,
        args.rating,
        args.body,
        args.bodyHash,
        args.sourceUrl,
        args.verification,
        args.authenticity,
        args.authFlags,
        args.status,
        obsStr,
      ],
    );
  }

  for (const ev of args.evidenceRows) {
    const evId = randomUUID();
    if (isMysql) {
      await db.query(
        `INSERT INTO trust_evidence (
           id, entity_id, review_id, param_id, param_version, value, source_type, source_key, observed_at, signals, extractor_version
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          evId,
          args.entityId,
          reviewId,
          ev.paramId,
          ev.paramVersion,
          ev.value,
          ev.sourceType,
          ev.sourceKey,
          obsStr,
          JSON.stringify(ev.signals),
          ev.extractorVersion,
        ],
      );
    } else {
      await db.query(
        `INSERT INTO trust_evidence (
           id, entity_id, review_id, param_id, param_version, value, source_type, source_key, observed_at, signals, extractor_version
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10::jsonb, $11)`,
        [
          evId,
          args.entityId,
          reviewId,
          ev.paramId,
          ev.paramVersion,
          ev.value,
          ev.sourceType,
          ev.sourceKey,
          obsStr,
          JSON.stringify(ev.signals),
          ev.extractorVersion,
        ],
      );
    }
  }

  return { reviewId, inserted: true };
}

export async function listEngineEvidenceForEntity(
  db: DbExecutor,
  entityId: string,
): Promise<Evidence[]> {
  const res = await db.query<{
    id: string;
    param_id: string;
    source_key: string;
    value: number;
    observed_at: string;
    signals: unknown;
  }>(
    db.dialect === "mysql"
      ? "SELECT id, param_id, source_key, value, observed_at, signals FROM trust_evidence WHERE entity_id = ?"
      : "SELECT id, param_id, source_key, value, observed_at, signals FROM trust_evidence WHERE entity_id = $1",
    [entityId],
  );

  return res.rows.map((r) => {
    const s = parseJsonColumn(r.signals);
    return {
      id: r.id,
      paramId: r.param_id,
      sourceKey: r.source_key,
      value: Number(r.value),
      observedAt: new Date(r.observed_at),
      A: Number(s.A ?? 0.5),
      V: Number(s.V ?? 0.5),
      SR: Number(s.SR ?? 0.6),
      L: Number(s.L ?? 0.7),
      Q: Number(s.Q ?? 0.7),
      CC: Number(s.CC ?? 0.7),
      Econf: Number(s.Econf ?? 0.9),
      expectationGap: Boolean(s.expectationGap),
      merchantTagged: Boolean(s.merchantTagged),
    };
  });
}

export async function getPeerContextForEntity(
  db: DbExecutor,
  entity: TrustEntityRow,
): Promise<PeerContext> {
  const isMysql = db.dialect === "mysql";
  const res = await db.query<{ count: string | number; avg_score: number | null }>(
    isMysql
      ? `SELECT COUNT(DISTINCT e.id) AS count, AVG(s.score) AS avg_score
         FROM trust_entities e
         INNER JOIN trust_score_snapshots s ON s.entity_id = e.id
         WHERE e.industry = ? AND e.id <> ? AND s.score IS NOT NULL
           AND s.as_of = (SELECT MAX(s2.as_of) FROM trust_score_snapshots s2 WHERE s2.entity_id = e.id)`
      : `SELECT COUNT(DISTINCT e.id)::text AS count, AVG(s.score) AS avg_score
         FROM trust_entities e
         INNER JOIN trust_score_snapshots s ON s.entity_id = e.id
         WHERE e.industry = $1 AND e.id <> $2 AND s.score IS NOT NULL
           AND s.as_of = (SELECT MAX(s2.as_of) FROM trust_score_snapshots s2 WHERE s2.entity_id = e.id)`,
    [entity.industry, entity.id],
  );

  const count = Number(res.rows[0]?.count ?? 0);
  const avg = res.rows[0]?.avg_score;
  return {
    peerCount: count,
    peerPrior: avg === null || avg === undefined ? null : Number(avg),
  };
}

export async function insertScoreSnapshot(
  db: DbExecutor,
  args: {
    entityId: string;
    score: number | null;
    confidence: "HIGH" | "MEDIUM" | "LOW";
    coverage: number;
    trend: "IMPROVING" | "STABLE" | "DECLINING" | "INSUFFICIENT";
    drivers: Array<{ paramId: string; effect: number }>;
    missingCritical: string[];
    paramsBreakdown: unknown[];
    versions: Record<string, unknown>;
    asOf: Date;
  },
): Promise<TrustSnapshotRow> {
  const isMysql = db.dialect === "mysql";
  const id = randomUUID();
  const asOfStr = formatDbDate(db.dialect, args.asOf);

  if (isMysql) {
    await db.query(
      `INSERT INTO trust_score_snapshots (
         id, entity_id, score, confidence, coverage, trend, drivers, missing_critical, params_breakdown, versions, as_of
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        args.entityId,
        args.score,
        args.confidence,
        args.coverage,
        args.trend,
        JSON.stringify(args.drivers),
        JSON.stringify(args.missingCritical),
        JSON.stringify(args.paramsBreakdown),
        JSON.stringify(args.versions),
        asOfStr,
      ],
    );
  } else {
    await db.query(
      `INSERT INTO trust_score_snapshots (
         id, entity_id, score, confidence, coverage, trend, drivers, missing_critical, params_breakdown, versions, as_of
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11::timestamptz)`,
      [
        id,
        args.entityId,
        args.score,
        args.confidence,
        args.coverage,
        args.trend,
        JSON.stringify(args.drivers),
        JSON.stringify(args.missingCritical),
        JSON.stringify(args.paramsBreakdown),
        JSON.stringify(args.versions),
        asOfStr,
      ],
    );
  }

  return (await getLatestSnapshot(db, args.entityId))!;
}

export async function getLatestSnapshot(
  db: DbExecutor,
  entityId: string,
): Promise<TrustSnapshotRow | null> {
  const res = await db.query<TrustSnapshotRow>(
    db.dialect === "mysql"
      ? "SELECT * FROM trust_score_snapshots WHERE entity_id = ? ORDER BY as_of DESC, created_at DESC LIMIT 1"
      : "SELECT * FROM trust_score_snapshots WHERE entity_id = $1 ORDER BY as_of DESC, created_at DESC LIMIT 1",
    [entityId],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    ...row,
    score: row.score === null ? null : Number(row.score),
    coverage: Number(row.coverage),
    drivers: parseJsonValue(row.drivers, []),
    missing_critical: parseJsonValue(row.missing_critical, []),
    params_breakdown: parseJsonValue(row.params_breakdown, []),
    versions: parseJsonColumn(row.versions),
  };
}

export async function listScoredEntities(
  db: DbExecutor,
  filters: { page: number; limit: number; industry?: string; search?: string },
): Promise<{ items: Array<{ entity: TrustEntityRow; snapshot: TrustSnapshotRow | null }>; total: number }> {
  const isMysql = db.dialect === "mysql";
  const ph = (n: number) => (isMysql ? "?" : `$${n}`);
  const conds: string[] = [];
  const params: unknown[] = [];

  if (filters.industry) {
    params.push(filters.industry);
    conds.push(`industry = ${ph(params.length)}`);
  }
  if (filters.search) {
    if (isMysql) {
      params.push(`%${filters.search}%`, `%${filters.search}%`);
      conds.push("(LOWER(name) LIKE LOWER(?) OR LOWER(slug) LIKE LOWER(?))");
    } else {
      params.push(`%${filters.search}%`);
      conds.push(`(name ILIKE $${params.length} OR slug ILIKE $${params.length})`);
    }
  }

  const whereSql = conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "";
  const offset = (filters.page - 1) * filters.limit;

  const [countRes, entitiesRes] = await Promise.all([
    db.query<{ count: string | number }>(
      `SELECT ${isMysql ? "COUNT(*)" : "COUNT(*)::text"} AS count FROM trust_entities ${whereSql}`,
      params,
    ),
    db.query<TrustEntityRow>(
      `SELECT * FROM trust_entities ${whereSql} ORDER BY updated_at DESC LIMIT ${ph(params.length + 1)} OFFSET ${ph(params.length + 2)}`,
      [...params, filters.limit, offset],
    ),
  ]);

  const items = await Promise.all(
    entitiesRes.rows.map(async (e) => ({
      entity: { ...e, metadata: parseJsonColumn(e.metadata) },
      snapshot: await getLatestSnapshot(db, e.id),
    })),
  );

  return { items, total: Number(countRes.rows[0]?.count ?? 0) };
}

export async function updateEntityGooglePlaceId(
  db: DbExecutor,
  entityId: string,
  googlePlaceId: string,
): Promise<void> {
  if (db.dialect === "mysql") {
    await db.query(
      "UPDATE trust_entities SET google_place_id = ?, updated_at = NOW(6) WHERE id = ?",
      [googlePlaceId, entityId],
    );
  } else {
    await db.query(
      "UPDATE trust_entities SET google_place_id = $1, updated_at = NOW() WHERE id = $2",
      [googlePlaceId, entityId],
    );
  }
}

export async function updateEntityGoogleStats(
  db: DbExecutor,
  entity: TrustEntityRow,
  args: {
    googlePlaceId?: string | null;
    metadataPatch: Record<string, unknown>;
  },
): Promise<TrustEntityRow> {
  const mergedMetadata = {
    ...(entity.metadata ?? {}),
    ...args.metadataPatch,
  };
  const nextPlaceId = args.googlePlaceId ?? entity.google_place_id ?? null;

  if (db.dialect === "mysql") {
    await db.query(
      "UPDATE trust_entities SET google_place_id = ?, metadata = ?, updated_at = NOW(6) WHERE id = ?",
      [nextPlaceId, JSON.stringify(mergedMetadata), entity.id],
    );
  } else {
    await db.query(
      "UPDATE trust_entities SET google_place_id = $1, metadata = $2::jsonb, updated_at = NOW() WHERE id = $3",
      [nextPlaceId, JSON.stringify(mergedMetadata), entity.id],
    );
  }

  return {
    ...entity,
    google_place_id: nextPlaceId,
    metadata: mergedMetadata,
  };
}

export async function countVisibleUserReviewsForEntity(
  db: DbExecutor,
  entityId: string,
): Promise<number> {
  const res = await db.query<{ count: string | number }>(
    db.dialect === "mysql"
      ? "SELECT COUNT(*) AS count FROM trust_reviews WHERE entity_id = ? AND source_id = 'tv:reviews' AND status = 'VISIBLE'"
      : "SELECT COUNT(*)::text AS count FROM trust_reviews WHERE entity_id = $1 AND source_id = 'tv:reviews' AND status = 'VISIBLE'",
    [entityId],
  );
  return Number(res.rows[0]?.count ?? 0);
}

export async function listRecentVisibleReviewsForEntity(
  db: DbExecutor,
  entityId: string,
  limit = 10,
): Promise<
  Array<{
    id: string;
    authorRef: string;
    rating: number | null;
    body: string;
    verification: string;
    observedAt: string;
  }>
> {
  const isMysql = db.dialect === "mysql";
  const res = await db.query<{
    id: string;
    author_ref: string;
    rating: number | null;
    body: string;
    verification: string;
    observed_at: string;
  }>(
    isMysql
      ? `SELECT id, author_ref, rating, body, verification, observed_at
         FROM trust_reviews
         WHERE entity_id = ? AND status = 'VISIBLE'
         ORDER BY observed_at DESC
         LIMIT ?`
      : `SELECT id, author_ref, rating, body, verification, observed_at
         FROM trust_reviews
         WHERE entity_id = $1 AND status = 'VISIBLE'
         ORDER BY observed_at DESC
         LIMIT $2`,
    [entityId, limit],
  );

  return res.rows.map((r) => ({
    id: r.id,
    authorRef: r.author_ref || "Verified Reader",
    rating: r.rating === null ? null : Number(r.rating),
    body: r.body,
    verification: r.verification,
    observedAt: r.observed_at,
  }));
}

export async function getReviewById(
  db: DbExecutor,
  reviewId: string,
): Promise<TrustReviewRow | null> {
  const res = await db.query<TrustReviewRow>(
    db.dialect === "mysql"
      ? "SELECT * FROM trust_reviews WHERE id = ?"
      : "SELECT * FROM trust_reviews WHERE id = $1",
    [reviewId],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    ...row,
    rating: row.rating === null ? null : Number(row.rating),
    authenticity: row.authenticity === null ? null : Number(row.authenticity),
    auth_flags: parseJsonValue(row.auth_flags, []),
  };
}

export async function listAuditQueueReviews(
  db: DbExecutor,
  limit = 25,
): Promise<TrustReviewRow[]> {
  const isMysql = db.dialect === "mysql";
  const res = await db.query<TrustReviewRow>(
    isMysql
      ? `SELECT r.* FROM trust_reviews r
         LEFT JOIN trust_calibration_labels l ON l.review_id = r.id
         WHERE l.id IS NULL AND (r.authenticity BETWEEN 0.30 AND 0.55 OR r.status = 'FILTERED' OR r.status = 'QUARANTINED')
         ORDER BY r.created_at DESC LIMIT ?`
      : `SELECT r.* FROM trust_reviews r
         LEFT JOIN trust_calibration_labels l ON l.review_id = r.id
         WHERE l.id IS NULL AND (r.authenticity BETWEEN 0.30 AND 0.55 OR r.status IN ('FILTERED', 'QUARANTINED'))
         ORDER BY r.created_at DESC LIMIT $1`,
    [limit],
  );
  return res.rows;
}

export async function insertCalibrationLabel(
  db: DbExecutor,
  args: {
    reviewId: string;
    entityId: string | null;
    isFake: boolean;
    labeledClaims: Array<{ paramId: string; value: number }>;
    predictedA: number | null;
    predictedEconf: number | null;
    notes: string;
    labeledBy: string;
  },
): Promise<TrustCalibrationRow> {
  const isMysql = db.dialect === "mysql";
  const id = randomUUID();

  if (isMysql) {
    await db.query(
      `INSERT INTO trust_calibration_labels (
         id, review_id, entity_id, is_fake, labeled_claims, predicted_a, predicted_econf, notes, labeled_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        args.reviewId,
        args.entityId,
        args.isFake ? 1 : 0,
        JSON.stringify(args.labeledClaims),
        args.predictedA,
        args.predictedEconf,
        args.notes,
        args.labeledBy,
      ],
    );
  } else {
    await db.query(
      `INSERT INTO trust_calibration_labels (
         id, review_id, entity_id, is_fake, labeled_claims, predicted_a, predicted_econf, notes, labeled_by
       ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9)`,
      [
        id,
        args.reviewId,
        args.entityId,
        args.isFake,
        JSON.stringify(args.labeledClaims),
        args.predictedA,
        args.predictedEconf,
        args.notes,
        args.labeledBy,
      ],
    );
  }

  const res = await db.query<TrustCalibrationRow>(
    isMysql
      ? "SELECT * FROM trust_calibration_labels WHERE id = ?"
      : "SELECT * FROM trust_calibration_labels WHERE id = $1",
    [id],
  );
  const row = res.rows[0]!;
  return {
    ...row,
    is_fake: Boolean(row.is_fake),
    labeled_claims: parseJsonValue(row.labeled_claims, []),
  };
}

export async function listCalibrationLabels(db: DbExecutor): Promise<TrustCalibrationRow[]> {
  const res = await db.query<TrustCalibrationRow>(
    "SELECT * FROM trust_calibration_labels ORDER BY created_at DESC LIMIT 500",
  );
  return res.rows.map((r) => ({
    ...r,
    is_fake: Boolean(r.is_fake),
    labeled_claims: parseJsonValue(r.labeled_claims, []),
  }));
}

export async function getPlatformBiasCandidates(
  db: DbExecutor,
): Promise<Array<{ sourceKey: string; externalAvg: number; firstPartyAvg: number; sampleCount: number }>> {
  const res = await db.query<{
    source_key: string;
    ext_avg: number;
    fp_avg: number;
    sample_count: string | number;
  }>(
    `SELECT e1.source_key,
            AVG(e1.value) AS ext_avg,
            AVG(e2.value) AS fp_avg,
            COUNT(*) AS sample_count
     FROM trust_evidence e1
     INNER JOIN trust_evidence e2
       ON e1.entity_id = e2.entity_id AND e1.param_id = e2.param_id
     WHERE e1.source_key NOT LIKE 'tv:%'
       AND e2.source_key LIKE 'tv:%'
     GROUP BY e1.source_key`,
  );

  return res.rows.map((r) => ({
    sourceKey: r.source_key,
    externalAvg: Number(r.ext_avg),
    firstPartyAvg: Number(r.fp_avg),
    sampleCount: Number(r.sample_count),
  }));
}
