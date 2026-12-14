import { createHash } from "node:crypto";

export interface AuthSignals {
  bodyLen: number;
  genericPhraseHits: number;
  exactDuplicates: number;
  nearDuplicateSim: number;
  accountAgeDays: number;
  userReviewsLast24h: number;
  entityReviewsLastHourZ: number;
  sharedDeviceUsers: number;
  hasConcreteDetail: boolean;
}

const GENERIC_PHRASES = [
  "great product",
  "best ever",
  "highly recommend",
  "waste of money",
  "do not buy",
  "scam company",
  "amazing service",
  "worst experience",
  "nice product",
  "very good",
];

/** Compute deterministic review authenticity score A in [0.05, 1.0]. */
export function authenticity(s: AuthSignals): { A: number; flags: string[] } {
  let A = 1;
  const flags: string[] = [];
  const pen = (f: number, flag: string) => {
    A *= f;
    flags.push(flag);
  };

  if (s.bodyLen < 40) pen(0.7, "TOO_SHORT");
  if (s.genericPhraseHits >= 2 && !s.hasConcreteDetail) pen(0.6, "GENERIC");
  if (s.exactDuplicates > 0) pen(0.1, "EXACT_DUPLICATE");
  else if (s.nearDuplicateSim > 0.85) pen(0.3, "NEAR_DUPLICATE");
  if (s.accountAgeDays < 1) pen(0.6, "NEW_ACCOUNT");
  if (s.userReviewsLast24h > 3) pen(0.5, "REVIEW_SPEED");
  if (s.entityReviewsLastHourZ > 3) pen(0.6, "BURST");
  if (s.sharedDeviceUsers >= 3) pen(0.3, "SHARED_DEVICE");
  if (s.hasConcreteDetail) A = Math.min(1, A * 1.1);

  return { A: Math.max(0.05, Math.min(1, A)), flags };
}

/** Combine heuristic authenticity with an optional trained classifier score conservatively. */
export function fuseAuthenticity(native: number, model?: number): number {
  return model == null ? native : Math.min(native, model);
}

export function computeBodyHash(text: string): string {
  return createHash("sha256")
    .update(text.toLowerCase().replace(/\s+/g, " ").trim())
    .digest("hex");
}

export function analyzeTextSignals(text: string): {
  bodyLen: number;
  genericPhraseHits: number;
  hasConcreteDetail: boolean;
  quality: number;
} {
  const clean = text.trim();
  const lower = clean.toLowerCase();
  const bodyLen = clean.length;

  let genericPhraseHits = 0;
  for (const phrase of GENERIC_PHRASES) {
    if (lower.includes(phrase)) genericPhraseHits += 1;
  }

  // Concrete detail: numbers (days, %, money, dates, order/claim counts) or specific timeframes
  const hasConcreteDetail =
    /\b\d+(?:\.\d+)?\s*(?:days?|hours?|hrs?|weeks?|months?|years?|%|rs\.?|inr|\$|₹)\b/i.test(clean) ||
    /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|202\d)\b/i.test(clean) ||
    /\b(?:claim|policy|branch|ticket|refund|invoice|hospital|service center|ombudsman)\b/i.test(lower);

  // Simple 0.3..1.0 detail quality score Q
  let quality = 0.4;
  if (bodyLen >= 60) quality += 0.15;
  if (bodyLen >= 160) quality += 0.15;
  if (hasConcreteDetail) quality += 0.2;
  if (genericPhraseHits === 0) quality += 0.1;
  quality = Math.min(1, Math.max(0.2, quality));

  return { bodyLen, genericPhraseHits, hasConcreteDetail, quality };
}
