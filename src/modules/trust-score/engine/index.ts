// TrustValue Trust Engine: PURE functions. No database, no network, no Date.now().
// All weights, ranges and thresholds are STARTING DEFAULTS to be tuned on labelled data.

export type Dir = "HIGHER_BETTER" | "LOWER_BETTER" | "CONTEXTUAL_ONLY";
export interface ParamDef {
  paramId: string; pillar: string; directionality: Dir;
  normalization: { min: number; max: number }; halfLifeMonths: number;
  weight: number; criticality: "CRITICAL" | "MEDIUM" | "LOW";
}
export interface Evidence {
  id: string; paramId: string; sourceKey: string; value: number; observedAt: Date;
  A: number; V: number; SR: number; L: number; Q: number; CC: number; Econf: number;
  expectationGap?: boolean; merchantTagged?: boolean;
}
export interface PeerContext { peerCount: number; peerPrior: number | null }

export const D = {
  K: 20, COLD_PRIOR: 50, MIN_PEERS: 5, MIN_A: 0.30, MIN_ECONF: 0.75,
  MS_PER_MONTH: 30.4375 * 864e5, DEFAULT_HL: 18,
} as const;
export const VERIFICATION = { POLICY: 1.0, ID: 0.9, PHONE: 0.7, EMAIL: 0.5 } as const;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Direction and range come from the parameter definition. Never assume bigger is better. */
export function normalize(v: number, p: ParamDef): number | null {
  const { min, max } = p.normalization;
  if (!Number.isFinite(v) || !Number.isFinite(min) || !Number.isFinite(max) || max <= min) return null;
  const t = clamp((v - min) / (max - min), 0, 1) * 100;
  return p.directionality === "LOWER_BETTER" ? 100 - t : t;
}

/** w = A × V × R × C × SR × mQ. Returns NaN-safe 0 when any signal is invalid. */
export function weightOf(e: Evidence, p: ParamDef, asOf: Date): number {
  const ageM = Math.max(0, (asOf.getTime() - e.observedAt.getTime()) / D.MS_PER_MONTH);
  const hl = p.halfLifeMonths > 0 ? p.halfLifeMonths : D.DEFAULT_HL;
  const R = Math.pow(0.5, ageM / hl);
  const C = e.expectationGap && p.pillar === "CUSTOMER_EXPERIENCE" && !e.merchantTagged ? 0.6 : 1;
  const mQ = clamp(0.25 + 0.75 * ((e.L + e.Q + e.CC + e.Econf) / 4), 0.25, 1);
  const w = clamp(e.A * e.V * R * C * e.SR * mQ, 0, 1);
  return Number.isFinite(w) ? w : 0;
}

export interface ParamResult {
  paramId: string; score: number | null; nEff: number; mean: number | null; sigma: number | null;
  K: number | null; sources: string[]; filtered: string[]; quarantined: string[];
}

export function scoreParameter(
  p: ParamDef,
  ev: Evidence[],
  asOf: Date,
  ctx: PeerContext,
  coldPrior: number = D.COLD_PRIOR,
): ParamResult {
  const filtered: string[] = [], quarantined: string[] = [];
  const used: { x: number; w: number; src: string }[] = [];
  for (const e of [...ev].sort((a, b) => a.id.localeCompare(b.id))) {       // stable order = reproducible
    if (!(e.A >= D.MIN_A)) { filtered.push(e.id); continue; }               // also catches NaN
    if (!(e.Econf >= D.MIN_ECONF)) { quarantined.push(e.id); continue; }
    const x = normalize(e.value, p);
    if (x === null) { quarantined.push(e.id); continue; }
    const w = weightOf(e, p, asOf);
    if (!(w > 0)) { quarantined.push(e.id); continue; }
    used.push({ x, w, src: e.sourceKey });
  }
  const nEff = used.reduce((s, u) => s + u.w, 0);
  if (!(nEff > 0)) {
    return { paramId: p.paramId, score: null, nEff: 0, mean: null, sigma: null, K: null, sources: [], filtered, quarantined };
  }
  const mean = used.reduce((s, u) => s + u.w * u.x, 0) / nEff;
  const sigma = Math.sqrt(Math.max(0, used.reduce((s, u) => s + u.w * (u.x - mean) ** 2, 0) / nEff));
  const K = clamp(1 - sigma / 50, 0, 1);
  const mu0 = ctx.peerCount >= D.MIN_PEERS && ctx.peerPrior !== null ? ctx.peerPrior : coldPrior;
  const score = (nEff * mean + D.K * mu0) / (nEff + D.K);                    // small-sample protection
  return { paramId: p.paramId, score, nEff, mean, sigma, K, sources: [...new Set(used.map(u => u.src))], filtered, quarantined };
}

export type Confidence = "HIGH" | "MEDIUM" | "LOW";
export type Trend = "IMPROVING" | "STABLE" | "DECLINING" | "INSUFFICIENT";
export interface EntityScore {
  score: number | null; confidence: Confidence; coverage: number;
  drivers: { paramId: string; effect: number }[]; missingCritical: string[]; params: ParamResult[];
}

export function scoreEntity(
  defs: ParamDef[],
  ev: Evidence[],
  asOf: Date,
  ctx: PeerContext,
  only?: Set<string>,
  coldPrior: number = D.COLD_PRIOR,
): EntityScore {
  const scorable = defs.filter(d => d.directionality !== "CONTEXTUAL_ONLY" && d.weight > 0 && (!only || only.has(d.paramId)));
  const params = scorable.map(d => scoreParameter(d, ev.filter(e => e.paramId === d.paramId), asOf, ctx, coldPrior));
  const measured = params.filter(r => r.score !== null);
  const wOf = (id: string) => scorable.find(d => d.paramId === id)!.weight;

  // Unmeasured parameters are EXCLUDED (never counted as 50); they lower coverage instead.
  const totalW = scorable.reduce((s, d) => s + d.weight, 0);
  const measW = measured.reduce((s, r) => s + wOf(r.paramId), 0);
  const coverage = totalW > 0 ? measW / totalW : 0;
  const score = measW > 0 ? measured.reduce((s, r) => s + wOf(r.paramId) * r.score!, 0) / measW : null;

  const missingCritical = scorable.filter(d => d.criticality === "CRITICAL" && !measured.some(r => r.paramId === d.paramId)).map(d => d.paramId);
  const sources = new Set(measured.flatMap(r => r.sources)).size;
  const K = measW > 0 ? measured.reduce((s, r) => s + wOf(r.paramId) * r.K!, 0) / measW : 0;
  const nEff = measured.reduce((s, r) => s + r.nEff, 0);

  // HIGH gate follows the spec (ADR-005). MEDIUM/LOW thresholds are a PROPOSAL: tune on real data.
  const confidence: Confidence =
    missingCritical.length === 0 && sources >= 3 && coverage >= 0.70 && K >= 0.65 ? "HIGH"
    : coverage >= 0.40 && nEff >= 10 ? "MEDIUM" : "LOW";

  const drivers = measured.map(r => ({ paramId: r.paramId, effect: wOf(r.paramId) * (r.score! - 50) }))
    .sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect)).slice(0, 4);
  return { score, confidence, coverage, drivers, missingCritical, params };
}

/** Compares now vs 90 days ago on the SAME parameters only (avoids mix-shift illusions). */
export function trendOf(defs: ParamDef[], ev: Evidence[], asOf: Date, ctx: PeerContext): Trend {
  const prevAsOf = new Date(asOf.getTime() - 90 * 864e5);
  const evPrev = ev.filter(e => e.observedAt <= prevAsOf);
  const now = scoreEntity(defs, ev, asOf, ctx), prev = scoreEntity(defs, evPrev, prevAsOf, ctx);
  const both = new Set(now.params.filter(r => r.score !== null).map(r => r.paramId)
    .filter(id => prev.params.some(p => p.paramId === id && p.score !== null)));
  if (both.size === 0) return "INSUFFICIENT";
  const a = scoreEntity(defs, ev, asOf, ctx, both).score!, b = scoreEntity(defs, evPrev, prevAsOf, ctx, both).score!;
  return a - b > 2 ? "IMPROVING" : a - b < -2 ? "DECLINING" : "STABLE";
}
