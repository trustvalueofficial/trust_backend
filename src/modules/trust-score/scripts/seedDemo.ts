import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getEnv } from "../../../config/env.js";
import { createLogger } from "../../../config/logger.js";
import { createDatabaseManager } from "../../../database/pool.js";
import { seedTrustScoreDefaults } from "../trustScore.repository.js";
import type { DbManager } from "../../../types/index.js";
import { scoreEntity, trendOf } from "../engine/index.js";
import { capConfidence } from "../engine/ingest.js";
import {
  getActiveParamsForIndustry,
  getPeerContextForEntity,
  insertReviewAndEvidence,
  insertScoreSnapshot,
  listEngineEvidenceForEntity,
  upsertEntity,
} from "../trustScore.repository.js";

export async function seedSafeGuardDemo(db: DbManager): Promise<{
  entityId: string;
  score: number | null;
}> {
  await seedTrustScoreDefaults(db);

  const entity = await upsertEntity(db, {
    slug: "safeguard-life",
    name: "SafeGuard Life Insurance",
    level: "BRAND",
    industry: "insurance",
    websiteUrl: "https://example.com",
    aliases: ["SafeGuard Life", "SafeGuard"],
    metadata: { seededDemo: true, country: "IN" },
  });

  const now = new Date();
  const sampleBody =
    "My SafeGuard Life term policy claim of $45,000 settled within 6 days with transparent paperwork.";
  const bodyHash = createHash("sha256").update(sampleBody.toLowerCase()).digest("hex");

  await insertReviewAndEvidence(db, {
    entityId: entity.id,
    userId: null,
    sourceId: "tv:reviews",
    externalId: "demo-safeguard-1",
    authorRef: "demo-policyholder",
    authorHash: "demo_hash_1",
    rating: 4,
    body: sampleBody,
    bodyHash,
    sourceUrl: null,
    verification: "POLICY",
    authenticity: 0.95,
    authFlags: [],
    status: "VISIBLE",
    observedAt: now,
    evidenceRows: [
      {
        paramId: "overall_satisfaction",
        paramVersion: "v1",
        value: 75,
        sourceType: "CUSTOMER",
        sourceKey: "tv:reviews",
        signals: { A: 0.95, V: 1.0, SR: 0.8, L: 0.9, Q: 0.85, CC: 0.5, Econf: 1 },
        extractorVersion: "det-v1",
      },
      {
        paramId: "claim_settlement_speed",
        paramVersion: "v1",
        value: 6,
        sourceType: "CUSTOMER",
        sourceKey: "tv:reviews",
        signals: { A: 0.95, V: 1.0, SR: 0.8, L: 0.9, Q: 0.85, CC: 0.5, Econf: 0.88 },
        extractorVersion: "det-v1",
      },
      {
        paramId: "claim_settlement_ratio",
        paramVersion: "v1",
        value: 96.4,
        sourceType: "REGULATOR",
        sourceKey: "regulator:irdai",
        signals: { A: 1.0, V: 1.0, SR: 0.95, L: 1.0, Q: 1.0, CC: 1.0, Econf: 1 },
        extractorVersion: "reg-v1",
      },
    ],
  });

  const [defs, ev, ctx] = await Promise.all([
    getActiveParamsForIndustry(db, entity.industry),
    listEngineEvidenceForEntity(db, entity.id),
    getPeerContextForEntity(db, entity),
  ]);

  const raw = scoreEntity(defs, ev, now, ctx);
  const confidence = capConfidence(raw.confidence, ev, 5, "tv:");
  const trend = trendOf(defs, ev, now, ctx);

  await insertScoreSnapshot(db, {
    entityId: entity.id,
    score: raw.score,
    confidence,
    coverage: raw.coverage,
    trend,
    drivers: raw.drivers,
    missingCritical: raw.missingCritical,
    paramsBreakdown: raw.params,
    versions: { engine: "1.0.0", industry: entity.industry, demoSeed: true },
    asOf: now,
  });

  return { entityId: entity.id, score: raw.score };
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  const env = getEnv();
  const logger = createLogger(env.LOG_LEVEL);
  const db = createDatabaseManager(env, logger);
  try {
    const out = await seedSafeGuardDemo(db);
    logger.info("SafeGuard Life demo seeded", out);
  } finally {
    await db.close();
  }
}
