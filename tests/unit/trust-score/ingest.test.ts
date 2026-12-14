import { describe, it, expect } from "vitest";
import {
  DEFAULT_POLICIES,
  dedupe,
  externalToEvidence,
  capConfidence,
  starsTo100,
  mayScore,
  type ExternalReview,
} from "../../../src/modules/trust-score/engine/ingest.js";
import { scoreParameter, type ParamDef } from "../../../src/modules/trust-score/engine/index.js";

const asOf = new Date("2026-11-14T00:00:00Z");
const overall: ParamDef = { paramId: "OVERALL", pillar: "CUSTOMER_EXPERIENCE", directionality: "HIGHER_BETTER",
  normalization: { min: 0, max: 100 }, halfLifeMonths: 18, weight: 1, criticality: "MEDIUM" };
const rev = (id: string, rating: number, text = "x".repeat(100)): ExternalReview => ({ sourceId: "licensed_aggregator", externalId: id, authorRef: "a" + id, rating, text: text + id, postedAt: asOf });
const approved = { ...DEFAULT_POLICIES.licensed_aggregator, legalStatus: "APPROVED" as const };

describe("source policy gate", () => {
  it("never scores display-only or pending sources", () => {
    expect(mayScore(DEFAULT_POLICIES.google_places).ok).toBe(false);
    const r = externalToEvidence(rev("1", 5), DEFAULT_POLICIES.licensed_aggregator, { overallParamId: "OVERALL", A: 0.9 });
    expect(r.evidence).toEqual([]); expect(r.skipped).toContain("PENDING_LEGAL");
  });
  it("scores an approved source with reduced trust", () => {
    const r = externalToEvidence(rev("1", 5), approved, { overallParamId: "OVERALL", A: 0.95 });
    expect(r.evidence).toHaveLength(1);
    expect(r.evidence[0].A).toBe(0.8);            // capped
    expect(r.evidence[0].V).toBe(0.5);
    expect(r.evidence[0].sourceKey).toBe("licensed_aggregator");   // platform-level source
    expect(r.evidence[0].value).toBe(100);
  });
});

describe("dedupe and conversion", () => {
  it("removes the same review seen twice, even from another platform", () => {
    const a = rev("1", 5); const b = { ...a, sourceId: "other", externalId: "zz" };
    expect(dedupe([a, b])).toHaveLength(1);
  });
  it("converts stars to 0-100 with optional bias", () => {
    expect(starsTo100(1)).toBe(0); expect(starsTo100(3)).toBe(50); expect(starsTo100(5, 10)).toBe(90);
  });
});

describe("cold start", () => {
  it("20 external 5-star reviews give a cautious score, never near 100", () => {
    const ev = Array.from({ length: 20 }, (_, i) => externalToEvidence(rev(String(i).padStart(2, "0"), 5), approved, { overallParamId: "OVERALL", A: 0.9 }).evidence).flat();
    const r = scoreParameter(overall, ev, asOf, { peerCount: 0, peerPrior: null });
    expect(r.score!).toBeGreaterThan(50); expect(r.score!).toBeLessThan(75);
  });
  it("caps confidence at MEDIUM without enough first-party evidence", () => {
    expect(capConfidence("HIGH", [], 10)).toBe("MEDIUM");
    const fp = Array.from({ length: 10 }, (_, i) => ({ id: "f" + i, paramId: "OVERALL", sourceKey: "tv:reviews", value: 80, observedAt: asOf, A: 1, V: 0.9, SR: 0.8, L: 1, Q: 1, CC: 1, Econf: 1 }));
    expect(capConfidence("HIGH", fp, 10)).toBe("HIGH");
    expect(capConfidence("LOW", [], 10)).toBe("LOW");
  });
});
