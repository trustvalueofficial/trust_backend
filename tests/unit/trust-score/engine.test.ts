import { describe, it, expect } from "vitest";
import {
  scoreEntity,
  scoreParameter,
  trendOf,
  normalize,
  type ParamDef,
  type Evidence,
} from "../../../src/modules/trust-score/engine/index.js";

const asOf = new Date("2026-11-14T00:00:00Z");
const months = (m: number) => new Date(asOf.getTime() - m * 30.4375 * 864e5);
const def: ParamDef = { paramId: "INSURANCE_CLAIM_SETTLEMENT_TIME", pillar: "REGULATORY_EVIDENCE", directionality: "LOWER_BETTER",
  normalization: { min: 5, max: 45 }, halfLifeMonths: 12, weight: 0.4, criticality: "CRITICAL" };
const peers = { peerCount: 0, peerPrior: null };
const mk = (id: string, value: number, over: Partial<Evidence> = {}): Evidence => ({
  id, paramId: def.paramId, sourceKey: "s-" + id, value, observedAt: months(0),
  A: 1, V: 1, SR: 1, L: 1, Q: 1, CC: 1, Econf: 1, ...over });

describe("SafeGuard Life (worked example)", () => {
  const ev: Evidence[] = [
    mk("a-reg", 12, { sourceKey: "irdai", observedAt: months(6) }),
    mk("b-c1", 30, { sourceKey: "tv:u1", observedAt: months(2), A: .9, V: .9, SR: .8, L: .9, Q: .9, CC: .9, Econf: .95 }),
    mk("c-c2", 8, { sourceKey: "tv:u2", observedAt: months(1), A: .8, V: .7, SR: .8, L: .8, Q: .8, CC: .8, Econf: .9 }),
    mk("d-fake", 45, { sourceKey: "tv:u3", observedAt: months(1), A: .25, V: .5, SR: .8, L: .5, Q: .5, CC: .5, Econf: .9 }),
  ];
  it("stays near the prior with little evidence and says LOW", () => {
    const r = scoreEntity([def], ev, asOf, peers);
    expect(r.params[0].filtered).toEqual(["d-fake"]);
    expect(r.params[0].nEff).toBeCloseTo(1.614, 2);
    expect(r.score).toBeCloseTo(51.47, 1);
    expect(r.confidence).toBe("LOW");
    expect(r.coverage).toBeCloseTo(1, 5);          // single-parameter registry here
  });
  it("is reproducible (same input, same output)", () => {
    expect(scoreEntity([def], ev, asOf, peers).score).toBe(scoreEntity([def], [...ev].reverse(), asOf, peers).score);
  });
});

describe("edge cases", () => {
  it("no evidence → null score, never a fake 50", () => {
    const r = scoreEntity([def], [], asOf, peers);
    expect(r.score).toBeNull(); expect(r.confidence).toBe("LOW"); expect(r.coverage).toBe(0);
  });
  it("all evidence filtered → null", () => {
    expect(scoreEntity([def], [mk("x", 10, { A: 0.1 })], asOf, peers).score).toBeNull();
  });
  it("NaN signals never leak into the score", () => {
    const r = scoreEntity([def], [mk("n1", 10, { A: NaN }), mk("n2", NaN), mk("n3", 10, { SR: NaN })], asOf, peers);
    expect(r.score).toBeNull();
  });
  it("future-dated evidence does not get weight above 1", () => {
    const r = scoreParameter(def, [mk("f", 10, { observedAt: months(-3) })], asOf, peers);
    expect(r.nEff).toBeLessThanOrEqual(1);
  });
  it("respects direction: lower days is better", () => {
    expect(normalize(8, def)).toBeCloseTo(92.5, 5);
    expect(normalize(30, def)).toBeCloseTo(37.5, 5);
  });
  it("low-confidence extraction is quarantined, not scored", () => {
    expect(scoreParameter(def, [mk("q", 10, { Econf: 0.5 })], asOf, peers).quarantined).toEqual(["q"]);
  });
});

describe("growth and trend", () => {
  it("many credible reviews approach the observed mean", () => {
    const many = Array.from({ length: 200 }, (_, i) => mk("m" + String(i).padStart(3, "0"), 17));   // 17 days → 70
    const r = scoreEntity([def], many, asOf, peers);
    expect(r.score).toBeCloseTo((200 * 70 + 20 * 50) / 220, 1);
  });
  it("a missing CRITICAL parameter blocks HIGH confidence", () => {
    const approval: ParamDef = { paramId: "INSURANCE_CLAIM_APPROVAL_RATE", pillar: "REGULATORY_EVIDENCE", directionality: "HIGHER_BETTER",
      normalization: { min: 60, max: 100 }, halfLifeMonths: 12, weight: 0.3, criticality: "CRITICAL" };
    const many = Array.from({ length: 200 }, (_, i) => mk("m" + String(i).padStart(3, "0"), 17));
    const r = scoreEntity([def, approval], many, asOf, peers);
    expect(r.missingCritical).toEqual(["INSURANCE_CLAIM_APPROVAL_RATE"]);
    expect(r.coverage).toBeCloseTo(0.4 / 0.7, 5);
    expect(r.confidence).toBe("MEDIUM");
    expect(scoreEntity([def], many, asOf, peers).confidence).toBe("HIGH");   // fully covered single-parameter registry
  });
  it("detects an improving trend on the same parameter", () => {
    const old = Array.from({ length: 30 }, (_, i) => mk("o" + String(i).padStart(2, "0"), 40, { observedAt: months(6) }));
    const recent = Array.from({ length: 30 }, (_, i) => mk("r" + String(i).padStart(2, "0"), 10, { observedAt: months(0) }));
    expect(trendOf([def], [...old, ...recent], asOf, peers)).toBe("IMPROVING");
  });
  it("trend is INSUFFICIENT without older evidence", () => {
    expect(trendOf([def], [mk("only-new", 10)], asOf, peers)).toBe("INSUFFICIENT");
  });
});
