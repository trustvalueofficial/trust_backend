import { simplifyClaims } from "wikibase-sdk";
import { wdk } from "wikibase-sdk/wikidata.org";

export interface WikidataBrandHqInfo {
  wikidataId: string;
  hqId: string | null;
  hqLabel: string | null;
  hqCoords: { lat: number; lng: number } | null;
}

const WIKIDATA_HEADERS = {
  Accept: "application/json",
  "User-Agent": "TrustValueBot/1.0 (https://trustvalue.ai)",
};

const INDUSTRY_HINTS: Record<string, string[]> = {
  insurance: ["insurance", "insurer", "life insurance", "assurance"],
  banking: ["bank", "banking", "financial", "nbfc", "lender"],
  healthcare: ["hospital", "healthcare", "medical", "clinic"],
  automobiles: ["motorcycle", "automotive", "car", "vehicle", "motors"],
  electronics: ["electronics", "consumer", "technology", "semiconductor", "appliance"],
  pharma: ["pharmaceutical", "pharma", "medicine", "drug"],
  "real-estate": ["real estate", "developer", "property", "construction"],
  investments: ["investment", "asset management", "mutual fund", "bank"],
  government: ["ministry", "government", "india", "public"],
};

function normalize(v: string): string {
  return v.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function hostFromUrl(raw?: string | null): string | null {
  if (!raw) return null;
  try {
    return new URL(raw).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: WIKIDATA_HEADERS,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function scoreWikidataCandidate(args: {
  targetName: string;
  industry: string;
  hqHint?: string | null;
  websiteHost?: string | null;
  entity: {
    labels?: Record<string, { value?: string }>;
    descriptions?: Record<string, { value?: string }>;
    claims?: Record<string, unknown>;
  };
}): number {
  const label = normalize(args.entity.labels?.en?.value ?? "");
  const desc = normalize(args.entity.descriptions?.en?.value ?? "");
  if (!label || desc.includes("disambiguation")) return -100;

  const claims = simplifyClaims(args.entity.claims as never) as Record<string, unknown[]>;
  let score = 0;

  const targetNorm = normalize(args.targetName);
  const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const wordRe = new RegExp(`\\b${escapeRe(targetNorm)}\\b`, "i");

  if (label === targetNorm) score += 25;
  else if (wordRe.test(label)) score += 12;
  else if (targetNorm.length > 4 && label.includes(targetNorm)) score += 8;
  else return -50;

  const keywords = INDUSTRY_HINTS[args.industry] ?? [];
  for (const kw of keywords) {
    if (desc.includes(kw) || label.includes(kw)) score += 22;
  }

  // Prefer entities that actually carry P159 headquarters metadata
  if (Array.isArray(claims.P159) && claims.P159.length > 0) score += 20;

  // Prefer India-domiciled entities when operating in Indian-regulated or Indian-hinted sectors
  const countries = (claims.P17 ?? []) as string[];
  const isIndiaContext =
    args.industry === "insurance" ||
    args.industry === "banking" ||
    (args.hqHint ? /\b(mumbai|bengaluru|pune|delhi|gurugram|hyderabad|chennai|lucknow|india)\b/i.test(args.hqHint) : false);
  if (isIndiaContext && countries.includes("Q668")) {
    score += 25;
  }

  if (args.websiteHost && Array.isArray(claims.P856)) {
    for (const url of claims.P856) {
      if (typeof url === "string" && hostFromUrl(url) === args.websiteHost) {
        score += 45;
      }
    }
  }

  // Penalize clear homonym mismatches (railways/music/ships for corporate profiles)
  if (/\b(railway|song|album|film|band|football|cricket|ship)\b/.test(desc) && !keywords.some((kw) => desc.includes(kw))) {
    score -= 50;
  }

  return score;
}

/**
 * Look up a brand's free structured knowledge graph entry on Wikidata using `wikibase-sdk`,
 * resolving its headquarters city/place (P159) and WGS84 coordinates (P625).
 */
export async function fetchWikidataBrandHq(args: {
  name: string;
  industry: string;
  hqHint?: string | null;
  websiteUrl?: string | null;
}): Promise<WikidataBrandHqInfo | null> {
  const cleanName = args.name.trim();
  if (!cleanName) return null;

  const queries = [cleanName];
  const primaryHintToken = args.industry === "automobiles" ? "motorcycle" : args.industry;
  if (cleanName.length <= 5 && primaryHintToken && primaryHintToken !== "universal") {
    queries.push(`${cleanName} ${primaryHintToken}`);
  }

  const candidateIds: string[] = [];
  const seenIds = new Set<string>();
  for (const q of queries) {
    const searchUrl = wdk.searchEntities({ search: q, language: "en", limit: 6 });
    const searchRes = await fetchJson<{ search?: Array<{ id?: string }> }>(searchUrl);
    for (const item of searchRes?.search ?? []) {
      if (item.id && !seenIds.has(item.id)) {
        seenIds.add(item.id);
        candidateIds.push(item.id);
      }
    }
  }

  if (candidateIds.length === 0) return null;

  const entUrl = wdk.getEntities({
    ids: candidateIds.slice(0, 10) as `Q${number}`[],
    languages: ["en"],
    props: ["claims", "labels", "descriptions"],
  });
  const entRes = await fetchJson<{
    entities?: Record<
      string,
      {
        id?: string;
        labels?: Record<string, { value?: string }>;
        descriptions?: Record<string, { value?: string }>;
        claims?: Record<string, unknown>;
      }
    >;
  }>(entUrl);

  const entities = entRes?.entities;
  if (!entities) return null;

  const websiteHost = hostFromUrl(args.websiteUrl);
  const ranked = candidateIds
    .map((id) => ({ id, entity: entities[id] }))
    .filter((entry) => Boolean(entry.entity))
    .map((entry) => ({
      ...entry,
      score: scoreWikidataCandidate({
        targetName: cleanName,
        industry: args.industry,
        hqHint: args.hqHint,
        websiteHost,
        entity: entry.entity!,
      }),
    }))
    .sort((a, b) => b.score - a.score);

  const best = ranked[0];
  if (!best || best.score < 10 || !best.entity) return null;

  const simple = simplifyClaims(best.entity.claims as never) as Record<string, unknown[]>;
  const hqIds = (simple.P159 ?? []) as string[];
  let hqId: string | null = hqIds[0] ?? null;
  let hqLabel: string | null = null;
  let hqCoords: { lat: number; lng: number } | null = null;

  // If caller already supplied a concrete city/address HQ hint (e.g. "Mumbai" or "Mattighofen, Austria"),
  // prefer resolving coordinates for that authoritative HQ hint if Wikidata's P159 city disagrees.
  if (hqId) {
    const hqUrl = wdk.getEntities({
      ids: [hqId] as `Q${number}`[],
      languages: ["en"],
      props: ["claims", "labels"],
    });
    const hqRes = await fetchJson<{
      entities?: Record<
        string,
        { labels?: Record<string, { value?: string }>; claims?: Record<string, unknown> }
      >;
    }>(hqUrl);
    const hqEntity = hqRes?.entities?.[hqId];
    if (hqEntity) {
      hqLabel = hqEntity.labels?.en?.value ?? null;
      const hqClaims = simplifyClaims(hqEntity.claims as never) as Record<string, unknown[]>;
      const coord = hqClaims.P625?.[0];
      if (Array.isArray(coord) && typeof coord[0] === "number" && typeof coord[1] === "number") {
        hqCoords = { lat: coord[0], lng: coord[1] };
      }
    }
  }

  // Fallback / city override when hqHint explicitly names a city not matching Wikidata's stub P159
  if (args.hqHint) {
    const hintLower = args.hqHint.toLowerCase();
    const hqLabelLower = (hqLabel ?? "").toLowerCase();
    const hintCityMatch = hintLower.split(",")[0]?.trim();
    if (!hqCoords || (hqLabelLower && hintCityMatch && !hintLower.includes(hqLabelLower))) {
      const citySearchUrl = wdk.searchEntities({
        search: hintCityMatch || args.hqHint,
        language: "en",
        limit: 3,
      });
      const citySearch = await fetchJson<{ search?: Array<{ id?: string }> }>(citySearchUrl);
      const cityId = citySearch?.search?.[0]?.id;
      if (cityId) {
        const cityEntUrl = wdk.getEntities({
          ids: [cityId] as `Q${number}`[],
          languages: ["en"],
          props: ["claims", "labels"],
        });
        const cityRes = await fetchJson<{
          entities?: Record<
            string,
            { labels?: Record<string, { value?: string }>; claims?: Record<string, unknown> }
          >;
        }>(cityEntUrl);
        const ce = cityRes?.entities?.[cityId];
        if (ce) {
          const cs = simplifyClaims(ce.claims as never) as Record<string, unknown[]>;
          const coord = cs.P625?.[0];
          if (Array.isArray(coord) && typeof coord[0] === "number" && typeof coord[1] === "number") {
            hqId = cityId;
            hqLabel = ce.labels?.en?.value ?? hqLabel;
            hqCoords = { lat: coord[0], lng: coord[1] };
          }
        }
      }
    }
  }

  return {
    wikidataId: best.id,
    hqId,
    hqLabel,
    hqCoords,
  };
}
