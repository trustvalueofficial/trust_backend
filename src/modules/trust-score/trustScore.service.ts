import { createHash } from "node:crypto";
import type { AppEnv } from "../../config/env.js";
import type { StructuredLogger } from "../../config/logger.js";
import type { AuthenticatedUser, DbManager } from "../../types/index.js";
import { AppError } from "../../utils/AppError.js";
import type { AuditLogInput } from "../audit/audit.repository.js";
import { recordAuditSafe } from "../audit/audit.service.js";
import { GoogleMapsAdapter } from "./connectors/googleMaps.adapter.js";
import { RedditAdapter } from "./connectors/reddit.adapter.js";
import type { ConnectorResult, DisplayExternalReview, SourceAdapter } from "./connectors/types.js";
import { WebPagesAdapter } from "./connectors/webPages.adapter.js";
import { fetchWikidataBrandHq } from "./connectors/wikidata.client.js";
import { analyzeTextSignals, authenticity, computeBodyHash } from "./engine/authenticity.js";
import { D, scoreEntity, trendOf, VERIFICATION, type Evidence, type ParamDef } from "./engine/index.js";
import {
  capConfidence,
  dedupe,
  externalToEvidence,
  mayScore,
  starsTo100,
  type LegalStatus,
  type SourcePolicy,
} from "./engine/ingest.js";
import { extractClaims } from "./extractors/claimExtractor.js";
import {
  collectReviewAuthSignals,
  countVisibleUserReviewsForEntity,
  getActiveParamsForIndustry,
  getEntityById,
  getEntityBySlug,
  getLatestSnapshot,
  getPeerContextForEntity,
  getPlatformBiasCandidates,
  getReviewById,
  insertCalibrationLabel,
  insertReviewAndEvidence,
  insertScoreSnapshot,
  linkEntityParent,
  listAuditQueueReviews,
  listCalibrationLabels,
  listEngineEvidenceForEntity,
  listRecentVisibleReviewsForEntity,
  listScoredEntities,
  listSourcePolicies,
  updateEntityGooglePlaceId,
  updateEntityGoogleStats,
  updateSourcePolicy,
  upsertEntity,
  type TrustEntityRow,
  type TrustSnapshotRow,
} from "./trustScore.repository.js";

export const TRUSTVALUE_AVERAGE_BASELINE = 40;
const GOOGLE_MAX_REFERENCE_WEIGHT = 0.50;
const GOOGLE_VOLUME_DAMPING_K = 300;
const GOOGLE_SYNC_TTL_MS = 24 * 60 * 60 * 1000;
const GOOGLE_RESOLVER_VERSION = "hq-bayesian-v5";

export interface GoogleMetadataSnapshot {
  googlePlaceId: string | null;
  googleRating: number | null;
  googleRatingCount: number;
  googleHeadBranchRating?: number | null;
  googleHeadBranchReviewCount?: number;
  googleLocalRating?: number | null;
  googleLocalReviewCount?: number;
  googleFiveStarCount: number;
  googleLowStarCount: number;
  googleSampleCount: number;
  googleBranchCount?: number;
  googleRadiusKm?: number | null;
  googleIsThinSample?: boolean;
  googleMapsUri: string | null;
  googleDisplayName: string | null;
  googleFormattedAddress?: string | null;
  googleScope?: "ENTITY" | "BRAND_HEAD_BRANCH" | null;
  googleBranchLabel?: string | null;
  googleResolverVersion?: string | null;
  wikidataId?: string | null;
  wikidataHqLabel?: string | null;
  googleSyncedAt: string | null;
}

export function extractGoogleMetadata(entity: TrustEntityRow): GoogleMetadataSnapshot {
  const m = entity.metadata ?? {};
  const parseOptRating = (raw: unknown): number | null =>
    typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? Number(raw.toFixed(1)) : null;
  const parseIntSafe = (raw: unknown): number =>
    typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;

  const rating = parseOptRating(m.googleRating);
  const headBranchRating = parseOptRating(m.googleHeadBranchRating);
  const localRating = parseOptRating(m.googleLocalRating);
  const ratingCount = parseIntSafe(m.googleRatingCount);
  const displayName = typeof m.googleDisplayName === "string" ? m.googleDisplayName : null;

  return {
    googlePlaceId: entity.google_place_id ?? null,
    googleRating: rating,
    googleRatingCount: ratingCount,
    googleHeadBranchRating: headBranchRating,
    googleHeadBranchReviewCount: parseIntSafe(m.googleHeadBranchReviewCount),
    googleLocalRating: localRating,
    googleLocalReviewCount: parseIntSafe(m.googleLocalReviewCount),
    googleFiveStarCount: parseIntSafe(m.googleFiveStarCount),
    googleLowStarCount: parseIntSafe(m.googleLowStarCount),
    googleSampleCount: parseIntSafe(m.googleSampleCount),
    googleBranchCount:
      typeof m.googleBranchCount === "number" && Number.isFinite(m.googleBranchCount)
        ? Math.max(0, Math.round(m.googleBranchCount))
        : undefined,
    googleRadiusKm:
      typeof m.googleRadiusKm === "number" && Number.isFinite(m.googleRadiusKm)
        ? Math.round(m.googleRadiusKm)
        : null,
    googleIsThinSample: ratingCount > 0 && ratingCount < 30,
    googleMapsUri: typeof m.googleMapsUri === "string" ? m.googleMapsUri : null,
    googleDisplayName: displayName,
    googleFormattedAddress:
      typeof m.googleFormattedAddress === "string" ? m.googleFormattedAddress : null,
    googleScope: rating !== null ? "ENTITY" : null,
    googleBranchLabel: rating !== null ? displayName || `${entity.name} Head Branch` : null,
    googleResolverVersion:
      typeof m.googleResolverVersion === "string" ? m.googleResolverVersion : null,
    wikidataId: typeof m.wikidataId === "string" ? m.wikidataId : null,
    wikidataHqLabel: typeof m.wikidataHqLabel === "string" ? m.wikidataHqLabel : null,
    googleSyncedAt: typeof m.googleSyncedAt === "string" ? m.googleSyncedAt : null,
  };
}

async function resolveEffectiveGoogleMetadata(
  db: DbManager,
  entity: TrustEntityRow,
  knownParent?: TrustEntityRow | null,
): Promise<GoogleMetadataSnapshot> {
  const own = extractGoogleMetadata(entity);
  if (own.googleRating !== null || entity.level !== "PRODUCT") {
    return own;
  }

  const parent =
    knownParent ??
    (entity.parent_id ? await getEntityById(db, entity.parent_id) : null);
  if (!parent) {
    return own;
  }

  const parentGoogle = extractGoogleMetadata(parent);
  if (parentGoogle.googleRating === null) {
    return own;
  }

  return {
    ...parentGoogle,
    googleScope: "BRAND_HEAD_BRANCH",
    googleBranchLabel: `${parent.name} Head Branch`,
  };
}

/**
 * Combines TrustValue's own user/audit score (35 baseline) with Google Maps as a
 * 50%-discounted reference scaled down when Google rater volume is small (e.g. 71 ratings).
 */
export function computeCombinedTrustScore(args: {
  tvRawScore: number | null;
  google: GoogleMetadataSnapshot;
}): number {
  const tvBase = args.tvRawScore ?? TRUSTVALUE_AVERAGE_BASELINE;
  const {
    googleRating,
    googleRatingCount,
    googleFiveStarCount,
    googleLowStarCount,
    googleSampleCount,
  } = args.google;

  if (googleRating === null || !Number.isFinite(googleRating) || googleRatingCount <= 0) {
    return Number(Math.max(0, Math.min(100, tvBase)).toFixed(1));
  }

  const googleNorm = Math.max(0, Math.min(100, ((googleRating - 1) / 4) * 100));
  const vol = googleRatingCount / (googleRatingCount + GOOGLE_VOLUME_DAMPING_K);
  const googleWeight = GOOGLE_MAX_REFERENCE_WEIGHT * vol;

  let starNudge = 0;
  if (googleSampleCount >= 3) {
    const fiveShare = googleFiveStarCount / googleSampleCount;
    const lowShare = googleLowStarCount / googleSampleCount;
    if (fiveShare >= 0.6 && googleRating >= 4.3) {
      starNudge = 2.5 * vol;
    } else if (lowShare >= 0.4) {
      starNudge = -2.5;
    }
  }

  const combined = (1 - googleWeight) * tvBase + googleWeight * googleNorm + starNudge;
  return Number(Math.max(0, Math.min(100, combined)).toFixed(1));
}

export type AuditRequestContext = Pick<AuditLogInput, "requestId" | "ipAddress" | "userAgent">;

function sha256Short(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

function resolveOverallParamId(defs: ParamDef[]): string {
  const exact = defs.find((d) => d.paramId === "overall_satisfaction");
  if (exact) return exact.paramId;
  const fallback = defs.find(
    (d) => d.directionality === "HIGHER_BETTER" && d.normalization.min === 0 && d.normalization.max === 100,
  );
  return fallback?.paramId ?? "overall_satisfaction";
}

function sourceTypeForPolicy(
  sourceId: string,
): "REGULATOR" | "CUSTOMER" | "COMPANY" | "INDEPENDENT" | "TRANSACTION" {
  if (sourceId === "tv:reviews" || sourceId === "reddit") return "CUSTOMER";
  if (sourceId === "brand_business_profile" || sourceId === "google_places") return "COMPANY";
  if (sourceId.includes("regulator")) return "REGULATOR";
  return "INDEPENDENT";
}

export async function recomputeEntitySnapshot(
  db: DbManager,
  entity: TrustEntityRow,
  asOf = new Date(),
  knownParent?: TrustEntityRow | null,
): Promise<{
  snapshot: TrustSnapshotRow;
  params: ReturnType<typeof scoreEntity>["params"];
}> {
  const [defs, ev, ctx, google] = await Promise.all([
    getActiveParamsForIndustry(db, entity.industry),
    listEngineEvidenceForEntity(db, entity.id),
    getPeerContextForEntity(db, entity),
    resolveEffectiveGoogleMetadata(db, entity, knownParent),
  ]);

  const raw = scoreEntity(defs, ev, asOf, ctx, undefined, TRUSTVALUE_AVERAGE_BASELINE);
  const confidence = capConfidence(raw.confidence, ev, 5, "tv:");
  const trend = trendOf(defs, ev, asOf, ctx);
  const combinedScore = computeCombinedTrustScore({ tvRawScore: raw.score, google });

  const snapshot = await insertScoreSnapshot(db, {
    entityId: entity.id,
    score: combinedScore,
    confidence,
    coverage: raw.coverage,
    trend,
    drivers: raw.drivers,
    missingCritical: raw.missingCritical,
    paramsBreakdown: raw.params,
    versions: {
      engine: "1.1.0",
      baseline: TRUSTVALUE_AVERAGE_BASELINE,
      industry: entity.industry,
      registryParams: defs.length,
      googleWeightMax: GOOGLE_MAX_REFERENCE_WEIGHT,
    },
    asOf,
  });

  return { snapshot, params: raw.params };
}

export async function listPublicTrustScores(
  db: DbManager,
  filters: { page: number; limit: number; industry?: string; search?: string },
) {
  return listScoredEntities(db, filters);
}

async function syncEntityGoogleIfStale(
  db: DbManager,
  env: AppEnv | undefined,
  entity: TrustEntityRow,
  mode: "auto" | "force" | "none" = "auto",
  hqHint?: string | null,
  pinnedPlaceId?: string | null,
): Promise<{ entity: TrustEntityRow; changed: boolean }> {
  if (mode === "none" || entity.level === "CATEGORY") {
    return { entity, changed: false };
  }
  if (!env?.GOOGLE_MAPS_API_KEY?.trim()) {
    return { entity, changed: false };
  }
  if (env.NODE_ENV === "test" && mode !== "force") {
    return { entity, changed: false };
  }

  const prevGoogle = extractGoogleMetadata(entity);
  const explicitPin = pinnedPlaceId?.trim() || null;
  const pinChanged = Boolean(explicitPin && explicitPin !== entity.google_place_id);
  const syncedMs = prevGoogle.googleSyncedAt ? Date.parse(prevGoogle.googleSyncedAt) : NaN;
  const isVersionCurrent = prevGoogle.googleResolverVersion === GOOGLE_RESOLVER_VERSION;
  const isFresh =
    isVersionCurrent &&
    !pinChanged &&
    Number.isFinite(syncedMs) &&
    Date.now() - syncedMs < GOOGLE_SYNC_TTL_MS;
  if (isFresh && mode !== "force") {
    return { entity, changed: false };
  }

  const policies = await listSourcePolicies(db);
  const policy = policies.find((p) => p.sourceId === "google_places");
  if (!policy || policy.legalStatus === "BLOCKED") {
    return { entity, changed: false };
  }

  // Prefer pinned HQ Place ID when supplied; otherwise re-resolve when upgrading legacy records
  const searchPlaceId =
    explicitPin ?? (isVersionCurrent && mode !== "force" ? entity.google_place_id : null);

  try {
    // Enrich brand headquarters coordinates & history from free Wikidata knowledge graph
    const wiki =
      entity.level !== "PRODUCT" && (env.NODE_ENV !== "test" || mode === "force")
        ? await fetchWikidataBrandHq({
            name: entity.name,
            industry: entity.industry,
            hqHint,
            websiteUrl: entity.website_url,
          })
        : null;

    const effectiveHqHint = hqHint ?? wiki?.hqLabel ?? null;
    const hqCenter = wiki?.hqCoords
      ? { lat: wiki.hqCoords.lat, lng: wiki.hqCoords.lng, label: wiki.hqLabel }
      : null;

    const adapter = new GoogleMapsAdapter(policy);
    const res = await adapter.collect(
      {
        entityId: entity.id,
        slug: entity.slug,
        name: entity.name,
        industry: entity.industry,
        level: entity.level,
        hqHint: effectiveHqHint,
        hqCenter,
        googlePlaceId: searchPlaceId,
        websiteUrl: entity.website_url,
      },
      env,
    );

    const summary = res.aggregateSummary;
    const nowIso = new Date().toISOString();
    const nextRating = summary?.rating ?? null;
    const nextCount = summary?.userRatingCount ?? 0;

    const updatedEntity = await updateEntityGoogleStats(db, entity, {
      googlePlaceId: res.resolvedPlaceId ?? null,
      metadataPatch: {
        googleRating: nextRating,
        googleRatingCount: nextCount,
        googleHeadBranchRating: summary?.headBranchRating ?? null,
        googleHeadBranchReviewCount: summary?.headBranchReviewCount ?? 0,
        googleLocalRating: summary?.localRating ?? null,
        googleLocalReviewCount: summary?.localReviewCount ?? 0,
        googleFiveStarCount: summary?.fiveStarCount ?? 0,
        googleLowStarCount: summary?.lowStarCount ?? 0,
        googleSampleCount: summary?.sampleReviewCount ?? 0,
        googleBranchCount: summary?.branchCount ?? 0,
        googleRadiusKm: summary?.radiusKm ?? null,
        googleIsThinSample: summary?.isThinSample ?? false,
        googleMapsUri: summary?.googleMapsUri ?? null,
        googleDisplayName: summary?.displayName ?? null,
        googleFormattedAddress: summary?.formattedAddress ?? null,
        wikidataId: wiki?.wikidataId ?? entity.metadata?.wikidataId ?? null,
        wikidataHqLabel: wiki?.hqLabel ?? entity.metadata?.wikidataHqLabel ?? null,
        googleResolverVersion: GOOGLE_RESOLVER_VERSION,
        googleSyncedAt: nowIso,
      },
    });

    const changed =
      prevGoogle.googleRating !== nextRating ||
      prevGoogle.googleRatingCount !== nextCount ||
      prevGoogle.googleFiveStarCount !== (summary?.fiveStarCount ?? 0) ||
      prevGoogle.googleLowStarCount !== (summary?.lowStarCount ?? 0);

    return { entity: updatedEntity, changed };
  } catch {
    return { entity, changed: false };
  }
}

async function resolveAndSyncWithParent(
  db: DbManager,
  env: AppEnv | undefined,
  entity: TrustEntityRow,
  opts?: {
    parentSlug?: string;
    parentName?: string;
    hqHint?: string;
    googlePlaceId?: string;
    sync?: "auto" | "force" | "none";
  },
): Promise<{
  entity: TrustEntityRow;
  parentEntity: TrustEntityRow | null;
  googleChanged: boolean;
}> {
  let parentEntity: TrustEntityRow | null = null;
  let current = entity;

  if (opts?.parentSlug) {
    parentEntity = await getEntityBySlug(db, opts.parentSlug);
    if (!parentEntity && opts.parentName) {
      parentEntity = await upsertEntity(db, {
        slug: opts.parentSlug,
        name: opts.parentName,
        level: "BRAND",
        industry: current.industry,
        metadata: { autoRegisteredFrom: "website" },
      });
    }
    if (parentEntity && current.parent_id !== parentEntity.id && parentEntity.id !== current.id) {
      await linkEntityParent(db, current.id, parentEntity.id);
      current = { ...current, parent_id: parentEntity.id };
    }
  } else if (current.parent_id) {
    parentEntity = await getEntityById(db, current.parent_id);
  }

  const syncMode = opts?.sync ?? "auto";
  let googleChanged = false;

  if (current.level === "PRODUCT" && parentEntity && !opts?.hqHint) {
    // Financial/SKU products share their Parent Brand's Head Branch unless pinned to a physical Place
    const syncedParent = await syncEntityGoogleIfStale(
      db,
      env,
      parentEntity,
      syncMode,
      null,
      opts?.googlePlaceId,
    );
    parentEntity = syncedParent.entity;
    googleChanged = syncedParent.changed;
  } else {
    const synced = await syncEntityGoogleIfStale(
      db,
      env,
      current,
      syncMode,
      opts?.hqHint,
      current.level === "PRODUCT" ? undefined : opts?.googlePlaceId,
    );
    current = synced.entity;
    googleChanged = synced.changed;
    if (current.level === "PRODUCT" && parentEntity && extractGoogleMetadata(current).googleRating === null) {
      const syncedParent = await syncEntityGoogleIfStale(
        db,
        env,
        parentEntity,
        syncMode,
        null,
        opts?.googlePlaceId,
      );
      parentEntity = syncedParent.entity;
      googleChanged = googleChanged || syncedParent.changed;
    }
  }

  return { entity: current, parentEntity, googleChanged };
}

export async function getPublicTrustScoreBySlug(
  db: DbManager,
  slug: string,
  env?: AppEnv,
  query?: {
    name?: string;
    level?: "BRAND" | "PRODUCT" | "CATEGORY" | "ORG";
    industry?: string;
    parentSlug?: string;
    parentName?: string;
    hqHint?: string;
    googlePlaceId?: string;
    sync?: "auto" | "force" | "none";
  },
) {
  let entity = await getEntityBySlug(db, slug);
  if (!entity) {
    if (query?.name) {
      entity = await upsertEntity(db, {
        slug,
        name: query.name,
        level: query.level ?? "BRAND",
        industry: query.industry ?? "universal",
        metadata: { autoRegisteredFrom: "website" },
      });
    } else {
      throw new AppError("Trust entity not found", 404, "NOT_FOUND");
    }
  }

  const resolved = await resolveAndSyncWithParent(db, env, entity, query);
  entity = resolved.entity;
  const effectiveGoogle = await resolveEffectiveGoogleMetadata(db, entity, resolved.parentEntity);

  let snapshot = resolved.googleChanged ? null : await getLatestSnapshot(db, entity.id);
  const snapshotBaseline =
    snapshot && snapshot.versions && typeof snapshot.versions === "object"
      ? (snapshot.versions as Record<string, unknown>).baseline
      : undefined;
  if (
    !snapshot ||
    snapshotBaseline !== TRUSTVALUE_AVERAGE_BASELINE ||
    (effectiveGoogle.googleRating !== null &&
      snapshot.score === TRUSTVALUE_AVERAGE_BASELINE &&
      effectiveGoogle.googleRating !== 3.0)
  ) {
    snapshot = (await recomputeEntitySnapshot(db, entity, new Date(), resolved.parentEntity)).snapshot;
  }

  const [recentReviews, trustValueReviewCount] = await Promise.all([
    listRecentVisibleReviewsForEntity(db, entity.id, 10),
    countVisibleUserReviewsForEntity(db, entity.id),
  ]);

  return {
    entity,
    snapshot,
    recentReviews,
    google: effectiveGoogle,
    trustValueReviewCount,
  };
}

export async function upsertTrustEntityService(
  db: DbManager,
  logger: StructuredLogger,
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
  actorUserId: string,
  reqCtx: AuditRequestContext,
) {
  const entity = await upsertEntity(db, input);
  const { snapshot } = await recomputeEntitySnapshot(db, entity, new Date());

  await recordAuditSafe(db, logger, {
    actorUserId,
    action: "TRUST_ENTITY_UPSERT",
    resourceType: "trust_entity",
    resourceId: entity.id,
    metadata: { slug: entity.slug, industry: entity.industry },
    requestId: reqCtx.requestId,
    ipAddress: reqCtx.ipAddress,
    userAgent: reqCtx.userAgent,
  });

  return { entity, snapshot, recentReviews: await listRecentVisibleReviewsForEntity(db, entity.id, 10) };
}

export async function submitUserReviewService(
  db: DbManager,
  env: AppEnv,
  logger: StructuredLogger,
  input: {
    entitySlug: string;
    entityName?: string;
    entityLevel?: "BRAND" | "PRODUCT" | "CATEGORY" | "ORG";
    industry?: string;
    parentSlug?: string;
    parentName?: string;
    hqHint?: string;
    rating?: number;
    body: string;
    verification?: "EMAIL" | "PHONE" | "ID" | "POLICY" | "EXTERNAL";
    authorName?: string;
    proofId?: string;
    deviceFingerprint?: string;
  },
  user: AuthenticatedUser | undefined,
  reqCtx: AuditRequestContext,
) {
  let entity = await getEntityBySlug(db, input.entitySlug);
  if (!entity) {
    if (!input.entityName) {
      throw new AppError("Trust entity not found", 404, "NOT_FOUND");
    }
    entity = await upsertEntity(db, {
      slug: input.entitySlug,
      name: input.entityName,
      level: input.entityLevel ?? "BRAND",
      industry: input.industry ?? "universal",
      metadata: { autoRegisteredFrom: "website" },
    });
  }

  const resolved = await resolveAndSyncWithParent(db, env, entity, {
    parentSlug: input.parentSlug,
    parentName: input.parentName,
    hqHint: input.hqHint,
    sync: "auto",
  });
  entity = resolved.entity;

  const asOf = new Date();
  const cleanBody = input.body.trim();
  const bodyHash = cleanBody.length > 0 ? computeBodyHash(cleanBody) : "";
  const authorHash = sha256Short(input.deviceFingerprint || user?.id || reqCtx.ipAddress || "anon");

  const authSig = await collectReviewAuthSignals(db, {
    entityId: entity.id,
    userId: user?.id ?? null,
    body: cleanBody,
    bodyHash,
    authorHash,
    asOf,
  });

  if (authSig.userReviewsLast24h >= 5) {
    throw new AppError("Daily user review submission limit reached", 429, "RATE_LIMITED");
  }

  const textSignals = analyzeTextSignals(cleanBody);
  const auth =
    cleanBody.length === 0 && input.rating !== undefined
      ? { A: 0.7, flags: ["STAR_ONLY"] }
      : authenticity({
          bodyLen: textSignals.bodyLen,
          genericPhraseHits: textSignals.genericPhraseHits,
          exactDuplicates: authSig.exactDuplicates,
          nearDuplicateSim: authSig.nearDuplicateSim,
          accountAgeDays: authSig.accountAgeDays,
          userReviewsLast24h: authSig.userReviewsLast24h,
          entityReviewsLastHourZ: authSig.entityReviewsLastHourZ,
          sharedDeviceUsers: authSig.sharedDeviceUsers,
          hasConcreteDetail: textSignals.hasConcreteDetail,
        });

  const defs = await getActiveParamsForIndustry(db, entity.industry);
  const overallParamId = resolveOverallParamId(defs);
  const extraction =
    cleanBody.length > 0
      ? await extractClaims(cleanBody, defs, {
          rating: input.rating,
          anthropicApiKey: env.ANTHROPIC_API_KEY,
          extractModel: env.EXTRACT_MODEL,
        })
      : { claims: [], quarantined: [], extractorVersion: "star-only-v1" };

  // Never trust client-supplied POLICY/ID tiers on unauthenticated public calls
  const verification: "EMAIL" | "PHONE" | "ID" | "POLICY" | "EXTERNAL" = user
    ? (input.verification ?? "EMAIL")
    : input.verification === "PHONE" || input.verification === "EMAIL"
      ? input.verification
      : "EXTERNAL";

  const vScore = verification === "EXTERNAL" ? 0.4 : VERIFICATION[verification];
  const status: "VISIBLE" | "FILTERED" | "QUARANTINED" =
    auth.A < D.MIN_A
      ? "FILTERED"
      : extraction.claims.length === 0 && input.rating === undefined && extraction.quarantined.length > 0
        ? "QUARANTINED"
        : "VISIBLE";

  const evidenceRows: Array<{
    paramId: string;
    paramVersion: string;
    value: number;
    sourceType: "REGULATOR" | "CUSTOMER" | "COMPANY" | "INDEPENDENT" | "TRANSACTION";
    sourceKey: string;
    signals: Record<string, unknown>;
    extractorVersion: string;
  }> = [];

  if (status === "VISIBLE") {
    const seenParams = new Set<string>();
    const baseSignals = {
      A: auth.A,
      V: vScore,
      SR: 0.8,
      L: cleanBody.length > 0 ? 0.9 : 0.35,
      Q: cleanBody.length > 0 ? textSignals.quality : 0.4,
      CC: 0.5,
      Econf: 1,
    };

    if (input.rating !== undefined && !extraction.claims.some((c) => c.paramId === overallParamId)) {
      seenParams.add(overallParamId);
      evidenceRows.push({
        paramId: overallParamId,
        paramVersion: "v1",
        value: starsTo100(input.rating),
        sourceType: "CUSTOMER",
        sourceKey: "tv:reviews",
        signals: { ...baseSignals, Econf: 1 },
        extractorVersion: extraction.extractorVersion,
      });
    }

    for (const c of extraction.claims) {
      if (seenParams.has(c.paramId)) continue;
      seenParams.add(c.paramId);
      evidenceRows.push({
        paramId: c.paramId,
        paramVersion: "v1",
        value: c.value,
        sourceType: "CUSTOMER",
        sourceKey: "tv:reviews",
        signals: { ...baseSignals, Econf: c.confidence, quote: c.quote },
        extractorVersion: extraction.extractorVersion,
      });
    }
  }

  const inserted = await db.withTransaction(async (tx) =>
    insertReviewAndEvidence(tx, {
      entityId: entity.id,
      userId: user?.id ?? null,
      sourceId: "tv:reviews",
      externalId: null,
      authorRef: input.authorName?.trim() || user?.email || "TrustValue Visitor",
      authorHash,
      rating: input.rating ?? null,
      body: cleanBody,
      bodyHash,
      sourceUrl: null,
      verification,
      authenticity: auth.A,
      authFlags: auth.flags,
      status,
      observedAt: asOf,
      evidenceRows,
    }),
  );

  const snapshot =
    evidenceRows.length === 0
      ? ((await getLatestSnapshot(db, entity.id)) ??
        (await recomputeEntitySnapshot(db, entity, asOf, resolved.parentEntity)).snapshot)
      : (await recomputeEntitySnapshot(db, entity, asOf, resolved.parentEntity)).snapshot;

  await recordAuditSafe(db, logger, {
    actorUserId: user?.id ?? null,
    action: "TRUST_REVIEW_SUBMIT",
    resourceType: "trust_review",
    resourceId: inserted.reviewId,
    metadata: {
      entitySlug: entity.slug,
      status,
      authenticity: auth.A,
      flags: auth.flags,
      evidenceCount: evidenceRows.length,
    },
    requestId: reqCtx.requestId,
    ipAddress: reqCtx.ipAddress,
    userAgent: reqCtx.userAgent,
  });

  const [trustValueReviewCount, effectiveGoogle] = await Promise.all([
    countVisibleUserReviewsForEntity(db, entity.id),
    resolveEffectiveGoogleMetadata(db, entity, resolved.parentEntity),
  ]);

  return {
    reviewId: inserted.reviewId,
    status,
    authenticity: auth.A,
    flags: auth.flags,
    extractedClaims: extraction.claims.length,
    quarantinedClaims: extraction.quarantined.length,
    snapshot,
    google: effectiveGoogle,
    trustValueReviewCount,
  };
}

export async function collectExternalSourcesService(
  db: DbManager,
  env: AppEnv,
  logger: StructuredLogger,
  slug: string,
  input: {
    sources: Array<"google_places" | "reddit" | "web_pages">;
    googlePlaceId?: string;
    webUrls?: string[];
    redditQuery?: string;
    asOf?: string;
  },
  actorUserId: string,
  reqCtx: AuditRequestContext,
) {
  const foundEntity = await getEntityBySlug(db, slug);
  if (!foundEntity) {
    throw new AppError("Trust entity not found", 404, "NOT_FOUND");
  }
  const entityId = foundEntity.id;
  let entity: TrustEntityRow = foundEntity;

  const policies = await listSourcePolicies(db);
  const policyById = new Map<string, SourcePolicy>(policies.map((p) => [p.sourceId, p]));
  const defs = await getActiveParamsForIndustry(db, entity.industry);
  const overallParamId = resolveOverallParamId(defs);
  const asOf = input.asOf ? new Date(input.asOf) : new Date();

  const adapters: SourceAdapter[] = [];
  for (const sourceId of input.sources) {
    const policy = policyById.get(sourceId);
    if (!policy) continue;
    if (sourceId === "google_places") adapters.push(new GoogleMapsAdapter(policy));
    if (sourceId === "reddit") adapters.push(new RedditAdapter(policy));
    if (sourceId === "web_pages") adapters.push(new WebPagesAdapter(policy));
  }

  const target = {
    entityId: entity.id,
    slug: entity.slug,
    name: entity.name,
    industry: entity.industry,
    googlePlaceId: input.googlePlaceId ?? entity.google_place_id,
    websiteUrl: entity.website_url,
    webUrls: input.webUrls,
    redditQuery: input.redditQuery,
  };

  const results: ConnectorResult[] = await Promise.all(
    adapters.map((adapter) => adapter.collect(target, env)),
  );

  const displayReviews: DisplayExternalReview[] = [];
  const sourceSummaries: Array<{
    sourceId: string;
    configured: boolean;
    legalStatus: LegalStatus;
    fetchedCount: number;
    storedReviews: number;
    storedEvidence: number;
    skippedReason?: string;
    note?: string;
  }> = [];

  let updatedGoogleStats = false;
  for (const res of results) {
    if (res.sourceId === "google_places" && (res.resolvedPlaceId || res.aggregateSummary)) {
      const summary = res.aggregateSummary;
      entity = await updateEntityGoogleStats(db, entity, {
        googlePlaceId: res.resolvedPlaceId ?? entity.google_place_id,
        metadataPatch: summary
          ? {
              googleRating: summary.rating,
              googleRatingCount: summary.userRatingCount,
              googleFiveStarCount: summary.fiveStarCount,
              googleLowStarCount: summary.lowStarCount,
              googleSampleCount: summary.sampleReviewCount,
              googleMapsUri: summary.googleMapsUri ?? null,
              googleDisplayName: summary.displayName ?? null,
              googleFormattedAddress: summary.formattedAddress ?? null,
              googleResolverVersion: GOOGLE_RESOLVER_VERSION,
              googleSyncedAt: new Date().toISOString(),
            }
          : {},
      });
      if (summary?.rating != null) {
        updatedGoogleStats = true;
      }
    } else if (res.resolvedPlaceId && res.resolvedPlaceId !== entity.google_place_id) {
      await updateEntityGooglePlaceId(db, entity.id, res.resolvedPlaceId);
    }

    displayReviews.push(...res.displayItems);

    const policy = policyById.get(res.sourceId);
    if (!policy) continue;

    const gate = mayScore(policy);
    if (!gate.ok) {
      sourceSummaries.push({
        sourceId: res.sourceId,
        configured: res.configured,
        legalStatus: res.legalStatus,
        fetchedCount: res.fetchedCount,
        storedReviews: 0,
        storedEvidence: 0,
        skippedReason: gate.reason,
        note: res.note,
      });
      continue;
    }

    const uniqueReviews = dedupe(res.reviews);
    let storedReviews = 0;
    let storedEvidence = 0;

    for (const rev of uniqueReviews) {
      const revText = rev.text ?? "";
      const revAuthorRef = rev.authorRef ?? "external";
      const textSignals = analyzeTextSignals(revText);
      const bodyHash = computeBodyHash(revText);
      const authorHash = sha256Short(`${rev.sourceId}:${revAuthorRef}`);
      const authSig = await collectReviewAuthSignals(db, {
        entityId: entity.id,
        userId: null,
        body: revText,
        bodyHash,
        authorHash,
        asOf,
      });

      const auth = authenticity({
        bodyLen: textSignals.bodyLen,
        genericPhraseHits: textSignals.genericPhraseHits,
        exactDuplicates: authSig.exactDuplicates,
        nearDuplicateSim: authSig.nearDuplicateSim,
        accountAgeDays: 30,
        userReviewsLast24h: 0,
        entityReviewsLastHourZ: authSig.entityReviewsLastHourZ,
        sharedDeviceUsers: 1,
        hasConcreteDetail: textSignals.hasConcreteDetail,
      });

      const extraction = await extractClaims(revText, defs, {
        platformBias: policy.platformBias,
        anthropicApiKey: env.ANTHROPIC_API_KEY,
        extractModel: env.EXTRACT_MODEL,
      });

      const nonOverallClaims = extraction.claims
        .filter((c) => c.paramId !== overallParamId)
        .map((c) => ({ paramId: c.paramId, value: c.value, confidence: c.confidence }));

      const mapped = externalToEvidence(rev, policy, {
        overallParamId,
        A: auth.A,
        claims: nonOverallClaims,
      });

      const status: "VISIBLE" | "FILTERED" | "QUARANTINED" =
        auth.A < D.MIN_A
          ? "FILTERED"
          : mapped.evidence.length === 0 && extraction.quarantined.length > 0
            ? "QUARANTINED"
            : "VISIBLE";

      const evidenceRows =
        status === "VISIBLE"
          ? mapped.evidence.map((ev) => ({
              paramId: ev.paramId,
              paramVersion: "v1",
              value: ev.value,
              sourceType: sourceTypeForPolicy(policy.sourceId),
              sourceKey: policy.sourceId,
              signals: {
                A: ev.A,
                V: ev.V,
                SR: ev.SR,
                L: ev.L,
                Q: ev.Q,
                CC: ev.CC,
                Econf: ev.Econf,
              },
              extractorVersion: extraction.extractorVersion,
            }))
          : [];

      const inserted = await db.withTransaction(async (tx) =>
        insertReviewAndEvidence(tx, {
          entityId,
          userId: null,
          sourceId: policy.sourceId,
          externalId: rev.externalId,
          authorRef: revAuthorRef,
          authorHash,
          rating: rev.rating ?? null,
          body: revText,
          bodyHash,
          sourceUrl: rev.url ?? null,
          verification: "EXTERNAL",
          authenticity: auth.A,
          authFlags: auth.flags,
          status,
          observedAt: rev.postedAt ?? asOf,
          evidenceRows,
        }),
      );

      if (inserted.inserted) {
        storedReviews += 1;
        storedEvidence += evidenceRows.length;
      }
    }

    sourceSummaries.push({
      sourceId: res.sourceId,
      configured: res.configured,
      legalStatus: res.legalStatus,
      fetchedCount: res.fetchedCount,
      storedReviews,
      storedEvidence,
      note: res.note,
    });
  }

  const totalStoredEvidence = sourceSummaries.reduce((acc, s) => acc + s.storedEvidence, 0);
  const snapshot =
    totalStoredEvidence === 0 && !updatedGoogleStats
      ? ((await getLatestSnapshot(db, entity.id)) ??
        (await recomputeEntitySnapshot(db, entity, asOf)).snapshot)
      : (await recomputeEntitySnapshot(db, entity, asOf)).snapshot;

  await recordAuditSafe(db, logger, {
    actorUserId,
    action: "TRUST_SOURCES_COLLECT",
    resourceType: "trust_entity",
    resourceId: entity.id,
    metadata: { slug: entity.slug, sourceSummaries },
    requestId: reqCtx.requestId,
    ipAddress: reqCtx.ipAddress,
    userAgent: reqCtx.userAgent,
  });

  return { entity, snapshot, sources: sourceSummaries, displayReviews };
}

export async function listSourcePoliciesService(db: DbManager) {
  return listSourcePolicies(db);
}

export async function updateSourcePolicyService(
  db: DbManager,
  logger: StructuredLogger,
  sourceId: string,
  patch: {
    legalStatus: LegalStatus;
    allowStorage?: boolean;
    baseV?: number;
    baseSR?: number;
    maxA?: number;
    platformBias?: number;
  },
  actorUserId: string,
  reqCtx: AuditRequestContext,
) {
  const updated = await updateSourcePolicy(db, sourceId, patch);
  if (!updated) {
    throw new AppError(`Source policy '${sourceId}' not found`, 404, "NOT_FOUND");
  }

  await recordAuditSafe(db, logger, {
    actorUserId,
    action: "TRUST_SOURCE_POLICY_UPDATE",
    resourceType: "trust_source_policy",
    resourceId: sourceId,
    metadata: { legalStatus: updated.legalStatus, allowStorage: updated.allowStorage },
    requestId: reqCtx.requestId,
    ipAddress: reqCtx.ipAddress,
    userAgent: reqCtx.userAgent,
  });

  return updated;
}

export async function listAuditQueueService(db: DbManager, limit = 25) {
  return listAuditQueueReviews(db, limit);
}

export async function labelCalibrationReviewService(
  db: DbManager,
  logger: StructuredLogger,
  reviewId: string,
  input: {
    isFake: boolean;
    labeledClaims: Array<{ paramId: string; value: number }>;
    notes: string;
  },
  actorUserId: string,
  reqCtx: AuditRequestContext,
) {
  const review = await getReviewById(db, reviewId);
  if (!review) {
    throw new AppError("Review not found", 404, "NOT_FOUND");
  }

  const label = await insertCalibrationLabel(db, {
    reviewId,
    entityId: review.entity_id,
    isFake: input.isFake,
    labeledClaims: input.labeledClaims,
    predictedA: review.authenticity,
    predictedEconf: null,
    notes: input.notes,
    labeledBy: actorUserId,
  });

  await recordAuditSafe(db, logger, {
    actorUserId,
    action: "TRUST_CALIBRATION_LABEL",
    resourceType: "trust_review",
    resourceId: reviewId,
    metadata: { labelId: label.id, isFake: input.isFake },
    requestId: reqCtx.requestId,
    ipAddress: reqCtx.ipAddress,
    userAgent: reqCtx.userAgent,
  });

  return label;
}

export async function runCalibrationService(
  db: DbManager,
  logger: StructuredLogger,
  options: { applyBiasUpdates: boolean },
  actorUserId: string,
  reqCtx: AuditRequestContext,
) {
  const [labels, biasCandidates] = await Promise.all([
    listCalibrationLabels(db),
    getPlatformBiasCandidates(db),
  ]);

  let brierSum = 0;
  let brierCount = 0;
  for (const label of labels) {
    if (label.predicted_a === null) continue;
    const predictedFakeProb = 1 - Number(label.predicted_a);
    const actualFake = label.is_fake ? 1 : 0;
    brierSum += (predictedFakeProb - actualFake) ** 2;
    brierCount += 1;
  }

  const brierFake = brierCount > 0 ? Number((brierSum / brierCount).toFixed(4)) : null;

  const appliedBiasUpdates: Array<{ sourceId: string; platformBias: number; sampleCount: number }> = [];
  const recommendedBias = biasCandidates.map((c) => {
    const suggestedBias = Number(
      Math.max(-25, Math.min(25, c.externalAvg - c.firstPartyAvg)).toFixed(2),
    );
    return { ...c, suggestedBias };
  });

  if (options.applyBiasUpdates) {
    for (const item of recommendedBias) {
      if (item.sampleCount < 10) continue;
      const updated = await updateSourcePolicy(db, item.sourceKey, {
        legalStatus: "APPROVED",
        platformBias: item.suggestedBias,
      });
      if (updated) {
        appliedBiasUpdates.push({
          sourceId: item.sourceKey,
          platformBias: item.suggestedBias,
          sampleCount: item.sampleCount,
        });
      }
    }
  }

  await recordAuditSafe(db, logger, {
    actorUserId,
    action: "TRUST_CALIBRATION_RUN",
    resourceType: "trust_calibration",
    resourceId: "global",
    metadata: {
      totalLabels: labels.length,
      brierFake,
      appliedBiasUpdates,
    },
    requestId: reqCtx.requestId,
    ipAddress: reqCtx.ipAddress,
    userAgent: reqCtx.userAgent,
  });

  return {
    totalLabels: labels.length,
    brierFake,
    biasCandidates: recommendedBias,
    appliedBiasUpdates,
  };
}
