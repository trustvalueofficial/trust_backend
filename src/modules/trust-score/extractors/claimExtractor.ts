import { z } from "zod";
import type { ParamDef } from "../engine/index.js";
import { starsTo100 } from "../engine/ingest.js";

export interface ExtractedClaimResult {
  paramId: string;
  value: number;
  quote: string;
  confidence: number;
  hasContext: boolean;
}

export interface ClaimExtractionOutput {
  claims: ExtractedClaimResult[];
  quarantined: Array<{ paramId?: string; reason: string }>;
  extractorVersion: string;
}

const llmOutSchema = z.object({
  claims: z.array(
    z.object({
      paramId: z.string(),
      value: z.number().nullable(),
      quote: z.string(),
      confidence: z.number().min(0).max(1),
      hasContext: z.boolean(),
    }),
  ),
});

const POSITIVE_WORDS = [
  "fast",
  "quick",
  "smooth",
  "helpful",
  "transparent",
  "approved",
  "settled",
  "reliable",
  "honest",
  "easy",
  "responsive",
  "clear",
  "recommend",
  "excellent",
  "good",
];

const NEGATIVE_WORDS = [
  "rejected",
  "denied",
  "delay",
  "delayed",
  "slow",
  "hidden",
  "fraud",
  "scam",
  "rude",
  "worst",
  "terrible",
  "horrible",
  "unresponsive",
  "cheated",
  "overcharged",
  "bad",
  "poor",
];

function scoreTextSentiment1to5(text: string): { score1to5: number; score0to100: number; conf: number } {
  const lower = text.toLowerCase();
  let pos = 0;
  let neg = 0;
  for (const w of POSITIVE_WORDS) {
    if (new RegExp(`\\b${w}\\b`, "i").test(lower)) pos += 1;
  }
  for (const w of NEGATIVE_WORDS) {
    if (new RegExp(`\\b${w}\\b`, "i").test(lower)) neg += 1;
  }
  const total = pos + neg;
  if (total === 0) {
    return { score1to5: 3, score0to100: 50, conf: 0.55 };
  }
  const ratio = (pos - neg) / total; // -1 .. +1
  const score1to5 = Math.min(5, Math.max(1, Number((3 + ratio * 2).toFixed(2))));
  const score0to100 = Math.round(((score1to5 - 1) / 4) * 100);
  const conf = Math.min(0.88, 0.72 + Math.min(total, 4) * 0.04);
  return { score1to5, score0to100, conf };
}

function validateClaimsAgainstParams(
  text: string,
  rawClaims: ExtractedClaimResult[],
  params: ParamDef[],
): {
  claims: ExtractedClaimResult[];
  quarantined: Array<{ paramId?: string; reason: string }>;
} {
  const byId = new Map(params.map((p) => [p.paramId, p]));
  const claims: ExtractedClaimResult[] = [];
  const quarantined: Array<{ paramId?: string; reason: string }> = [];

  for (const c of rawClaims) {
    const p = byId.get(c.paramId);
    if (!p) {
      quarantined.push({ paramId: c.paramId, reason: "UNKNOWN_PARAM" });
      continue;
    }
    if (!Number.isFinite(c.value)) {
      quarantined.push({ paramId: c.paramId, reason: "NON_FINITE_VALUE" });
      continue;
    }
    if (c.quote && !text.includes(c.quote)) {
      quarantined.push({ paramId: c.paramId, reason: "QUOTE_NOT_IN_TEXT" });
      continue;
    }
    const minGuard = p.normalization.min >= 0 ? p.normalization.min * 0.25 : p.normalization.min * 4;
    const maxGuard = p.normalization.max * 4;
    if (c.value < minGuard || c.value > maxGuard) {
      quarantined.push({ paramId: c.paramId, reason: "OUT_OF_RANGE" });
      continue;
    }
    if (c.confidence < 0.75) {
      quarantined.push({ paramId: c.paramId, reason: "LOW_CONFIDENCE" });
      continue;
    }
    claims.push(c);
  }

  return { claims, quarantined };
}

/**
 * Deterministic zero-LLM claim + sentiment extractor.
 * Converts explicit star ratings, extracts numeric claims (days, %), and derives
 * dimension signals when concrete context keywords exist.
 */
export function extractDeterministicClaims(
  text: string,
  params: ParamDef[],
  options: { rating?: number | null; platformBias?: number } = {},
): ClaimExtractionOutput {
  const candidates: ExtractedClaimResult[] = [];
  const paramIds = new Set(params.map((p) => p.paramId));
  const clean = text.trim();
  const hasContext = clean.length >= 60;

  // 1. Star rating -> overall experience (0..100)
  if (
    options.rating !== undefined &&
    options.rating !== null &&
    Number.isFinite(options.rating) &&
    paramIds.has("UNIVERSAL_OVERALL_EXPERIENCE")
  ) {
    candidates.push({
      paramId: "UNIVERSAL_OVERALL_EXPERIENCE",
      value: starsTo100(options.rating, options.platformBias ?? 0),
      quote: "",
      confidence: 1,
      hasContext,
    });
  }

  // 2. Insurance / SLA settlement days: e.g. "took 30 days to settle"
  const daysMatch = clean.match(
    /(?:claim|settl\w*|payout|refund|approv\w*|discharg\w*)[^.?!;\n]{0,50}?\b(\d+(?:\.\d+)?)\s*(days?|business days?|hrs?|hours?)\b|\b(\d+(?:\.\d+)?)\s*(days?)\b[^.?!;\n]{0,40}?(?:claim|settl\w*|payout|refund)/i,
  );
  if (daysMatch && paramIds.has("INSURANCE_CLAIM_SETTLEMENT_TIME")) {
    const rawNum = Number(daysMatch[1] ?? daysMatch[3]);
    const unit = (daysMatch[2] ?? daysMatch[4] ?? "days").toLowerCase();
    const daysVal = unit.startsWith("hr") || unit.startsWith("hour") ? rawNum / 24 : rawNum;
    if (Number.isFinite(daysVal)) {
      candidates.push({
        paramId: "INSURANCE_CLAIM_SETTLEMENT_TIME",
        value: Number(daysVal.toFixed(2)),
        quote: daysMatch[0],
        confidence: 0.9,
        hasContext: true,
      });
    }
  }

  // 3. Approval rate percentage: e.g. "98.5% claim approval"
  const pctMatch = clean.match(
    /(\d{2,3}(?:\.\d+)?)\s*%\s*(?:claim|approv\w*|settl\w*)|(?:claim|approv\w*|settl\w*)[^.?!;\n]{0,30}?(\d{2,3}(?:\.\d+)?)\s*%/i,
  );
  if (pctMatch && paramIds.has("INSURANCE_CLAIM_APPROVAL_RATE")) {
    const pctVal = Number(pctMatch[1] ?? pctMatch[2]);
    if (Number.isFinite(pctVal)) {
      candidates.push({
        paramId: "INSURANCE_CLAIM_APPROVAL_RATE",
        value: pctVal,
        quote: pctMatch[0],
        confidence: 0.88,
        hasContext: true,
      });
    }
  }

  // 4. Sentiment signals when text expresses clear praise/criticism
  const sentiment = scoreTextSentiment1to5(clean);
  if (!candidates.some((c) => c.paramId === "UNIVERSAL_OVERALL_EXPERIENCE") && paramIds.has("UNIVERSAL_OVERALL_EXPERIENCE")) {
    candidates.push({
      paramId: "UNIVERSAL_OVERALL_EXPERIENCE",
      value: sentiment.score0to100,
      quote: clean.slice(0, 120),
      confidence: sentiment.conf,
      hasContext,
    });
  }

  if (/\b(?:support|service|staff|agent|representative|response|helpdesk)\b/i.test(clean)) {
    const target = paramIds.has("INSURANCE_CUSTOMER_SERVICE")
      ? "INSURANCE_CUSTOMER_SERVICE"
      : paramIds.has("UNIVERSAL_SUPPORT_SLA")
        ? "UNIVERSAL_SUPPORT_SLA"
        : null;
    if (target) {
      candidates.push({
        paramId: target,
        value: options.rating ?? sentiment.score1to5,
        quote: clean.slice(0, 120),
        confidence: Math.max(sentiment.conf, options.rating ? 0.82 : 0),
        hasContext,
      });
    }
  }

  if (/\b(?:hidden|clause|terms|transparent|clarity|policy wording|fees?|charges?)\b/i.test(clean)) {
    const target = paramIds.has("INSURANCE_COVERAGE_CLARITY")
      ? "INSURANCE_COVERAGE_CLARITY"
      : paramIds.has("UNIVERSAL_TRANSPARENCY_COMPLIANCE")
        ? "UNIVERSAL_TRANSPARENCY_COMPLIANCE"
        : null;
    if (target) {
      candidates.push({
        paramId: target,
        value: options.rating ?? sentiment.score1to5,
        quote: clean.slice(0, 120),
        confidence: Math.max(sentiment.conf, options.rating ? 0.8 : 0),
        hasContext,
      });
    }
  }

  if (/\b(?:value|price|worth|quality|feature|plan|product|warranty)\b/i.test(clean) && paramIds.has("UNIVERSAL_PRODUCT_VALUE")) {
    candidates.push({
      paramId: "UNIVERSAL_PRODUCT_VALUE",
      value: options.rating ?? sentiment.score1to5,
      quote: clean.slice(0, 120),
      confidence: Math.max(sentiment.conf, options.rating ? 0.8 : 0),
      hasContext,
    });
  }

  const { claims, quarantined } = validateClaimsAgainstParams(clean, candidates, params);
  return { claims, quarantined, extractorVersion: "det-1" };
}

/**
 * Optional LLM claim extractor (uses Anthropic if ANTHROPIC_API_KEY is present,
 * otherwise falls back transparently to extractDeterministicClaims).
 */
export async function extractClaims(
  text: string,
  params: ParamDef[],
  options: {
    rating?: number | null;
    platformBias?: number;
    anthropicApiKey?: string;
    extractModel?: string;
  } = {},
): Promise<ClaimExtractionOutput> {
  const det = extractDeterministicClaims(text, params, options);
  const apiKey = options.anthropicApiKey?.trim();
  if (!apiKey || text.trim().length < 20) {
    return det;
  }

  try {
    const allowed = params.map((p) => `${p.paramId} (${p.directionality}, ${p.normalization.min}-${p.normalization.max})`).join("\n");
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: options.extractModel || "claude-3-5-sonnet-latest",
        max_tokens: 700,
        system:
          "Extract factual claims from a review using ONLY the listed parameter ids. " +
          "Never invent numbers. Quote exact substrings from the review. Return JSON only: " +
          '{"claims":[{"paramId":"...","value":number|null,"quote":"...","confidence":0..1,"hasContext":boolean}]}.',
        messages: [{ role: "user", content: `Parameters:\n${allowed}\n\nReview:\n${text}` }],
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) return det;
    const payload = (await res.json()) as { content?: Array<{ type: string; text?: string }> };
    const rawText = (payload.content ?? [])
      .map((b) => (b.type === "text" ? (b.text ?? "") : ""))
      .join("")
      .replace(/```json|```/g, "")
      .trim();

    const parsed = llmOutSchema.safeParse(JSON.parse(rawText));
    if (!parsed.success) {
      return {
        claims: det.claims,
        quarantined: [...det.quarantined, { reason: "LLM_BAD_JSON" }],
        extractorVersion: det.extractorVersion,
      };
    }

    const llmClaims: ExtractedClaimResult[] = parsed.data.claims
      .filter((c): c is typeof c & { value: number } => c.value !== null)
      .map((c) => ({
        paramId: c.paramId,
        value: c.value,
        quote: c.quote,
        confidence: c.confidence,
        hasContext: c.hasContext,
      }));

    const validated = validateClaimsAgainstParams(text, llmClaims, params);
    // Keep deterministic star overall rating if LLM didn't emit one
    const merged = [...validated.claims];
    for (const dClaim of det.claims) {
      if (!merged.some((m) => m.paramId === dClaim.paramId)) {
        merged.push(dClaim);
      }
    }

    return {
      claims: merged,
      quarantined: [...validated.quarantined, ...det.quarantined],
      extractorVersion: "llm-1",
    };
  } catch {
    return det;
  }
}
