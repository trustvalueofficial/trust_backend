// External-source ingestion helpers. Separate from the pure engine on purpose:
// this file knows about platforms and legal status; the engine does not.
// Every number here is a STARTING DEFAULT. Platform terms change: re-check them and get legal advice.
import { createHash } from "node:crypto";
import type { Evidence, Confidence } from "./index.js";

export type SourceTier = "FIRST_PARTY_USER" | "LICENSED_API" | "BRAND_CONNECTED" | "PUBLIC_DATASET" | "OFFICIAL_SPEC";
/** APPROVED = owner confirmed terms allow storing + scoring. Anything else is never scored. */
export type LegalStatus = "APPROVED" | "PENDING_LEGAL" | "DISPLAY_ONLY" | "BLOCKED";

export interface SourcePolicy {
  sourceId: string;                 // becomes Evidence.sourceKey: platform-level, NOT per reviewer
  tier: SourceTier;
  legalStatus: LegalStatus;
  allowStorage: boolean;            // may we keep the content in our database?
  attributionRequired: boolean;
  baseV: number;                    // verification strength for unverifiable outside reviewers
  baseSR: number;                   // source reliability for customer-experience claims
  maxA: number;                     // cap on authenticity (we cannot see reviewer history)
  platformBias: number;             // points to subtract from 0-100 star conversion; learn from data, default 0
}

export interface ExternalReview {
  sourceId: string; externalId: string; authorRef?: string;
  rating?: number;                  // 1-5 stars if the platform has them
  text?: string; postedAt: Date; url?: string;
}
export interface ExtractedClaim { paramId: string; value: number; confidence: number }

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Conservative defaults: nothing external is scored until the owner flips legalStatus to APPROVED. */
export const DEFAULT_POLICIES: Record<string, SourcePolicy> = {
  google_places: { sourceId: "google_places", tier: "LICENSED_API", legalStatus: "DISPLAY_ONLY", allowStorage: false,
    attributionRequired: true, baseV: 0.4, baseSR: 0.6, maxA: 0.8, platformBias: 0 },
  brand_business_profile: { sourceId: "brand_business_profile", tier: "BRAND_CONNECTED", legalStatus: "PENDING_LEGAL", allowStorage: true,
    attributionRequired: true, baseV: 0.5, baseSR: 0.7, maxA: 0.85, platformBias: 0 },
  licensed_aggregator: { sourceId: "licensed_aggregator", tier: "LICENSED_API", legalStatus: "PENDING_LEGAL", allowStorage: true,
    attributionRequired: true, baseV: 0.5, baseSR: 0.6, maxA: 0.8, platformBias: 0 },
  regulator_open_data: { sourceId: "regulator_open_data", tier: "PUBLIC_DATASET", legalStatus: "PENDING_LEGAL", allowStorage: true,
    attributionRequired: true, baseV: 1.0, baseSR: 1.0, maxA: 1.0, platformBias: 0 },
};

export function mayScore(p: SourcePolicy): { ok: boolean; reason?: string } {
  if (p.legalStatus !== "APPROVED") return { ok: false, reason: `legalStatus=${p.legalStatus}` };
  if (!p.allowStorage) return { ok: false, reason: "storage not allowed" };
  return { ok: true };
}

const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();
export function dedupeKey(r: ExternalReview): string {
  return createHash("sha256").update(norm(r.text ?? "") + "|" + (r.authorRef ?? "")).digest("hex");
}
/** Drops items already seen (same text + author), including copies from other platforms. */
export function dedupe(rs: ExternalReview[], seen: Set<string> = new Set()): ExternalReview[] {
  const out: ExternalReview[] = [];
  for (const r of rs) { const k = dedupeKey(r); if (!seen.has(k)) { seen.add(k); out.push(r); } }
  return out;
}

export const starsTo100 = (stars: number, bias = 0) => clamp(((stars - 1) / 4) * 100 - bias, 0, 100);

/** Converts one outside review into engine Evidence. Returns [] with a reason when policy forbids scoring. */
export function externalToEvidence(
  r: ExternalReview, policy: SourcePolicy,
  o: { overallParamId: string; A: number; claims?: ExtractedClaim[] },
): { evidence: Evidence[]; skipped?: string } {
  const gate = mayScore(policy);
  if (!gate.ok) return { evidence: [], skipped: gate.reason };
  const base = {
    sourceKey: policy.sourceId, observedAt: r.postedAt, A: Math.min(o.A, policy.maxA), V: policy.baseV, SR: policy.baseSR,
    L: 0.7, Q: r.text && r.text.length > 80 ? 0.8 : 0.5, CC: 0.5,
  };
  const evidence: Evidence[] = [];
  if (r.rating !== undefined && Number.isFinite(r.rating)) {
    // Stars are normalised 0-100 here, so the overall parameter must be defined with min 0 and max 100.
    evidence.push({ ...base, id: `${policy.sourceId}:${r.externalId}:overall`, paramId: o.overallParamId,
      value: starsTo100(r.rating, policy.platformBias), Econf: 1 });
  }
  for (const c of o.claims ?? []) {
    evidence.push({ ...base, id: `${policy.sourceId}:${r.externalId}:${c.paramId}`, paramId: c.paramId, value: c.value, Econf: c.confidence });
  }
  return { evidence };
}

/** Outside data alone must not earn HIGH confidence: require enough first-party (TrustValue user) evidence. */
export function capConfidence(conf: Confidence, ev: Evidence[], minFirstParty = 10, firstPartyPrefix = "tv:"): Confidence {
  const n = ev.filter(e => e.sourceKey.startsWith(firstPartyPrefix) && e.V >= 0.5).length;
  return conf === "HIGH" && n < minFirstParty ? "MEDIUM" : conf;
}
