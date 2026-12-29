import { createHash } from "node:crypto";
import type { AppEnv } from "../../../config/env.js";
import type { ExternalReview, SourcePolicy } from "../engine/ingest.js";
import type {
  ConnectorResult,
  ConnectorTarget,
  DisplayExternalReview,
  SourceAdapter,
} from "./types.js";

interface PlaceCandidate {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude?: number; longitude?: number };
  rating?: number;
  userRatingCount?: number;
  primaryType?: string;
  types?: string[];
  googleMapsUri?: string;
}

interface PlacesTextSearchResponse {
  places?: PlaceCandidate[];
}

interface PlacesDetailsResponse {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude?: number; longitude?: number };
  rating?: number;
  userRatingCount?: number;
  googleMapsUri?: string;
  reviews?: Array<{
    name?: string;
    relativePublishTimeDescription?: string;
    rating?: number;
    text?: { text?: string };
    originalText?: { text?: string };
    authorAttribution?: {
      displayName?: string;
      uri?: string;
      photoUri?: string;
    };
    publishTime?: string;
    googleMapsUri?: string;
  }>;
}

const BRAND_STOP_TOKENS = new Set([
  "insurance",
  "ltd",
  "limited",
  "private",
  "pvt",
  "co",
  "corp",
  "company",
  "group",
  "services",
  "allied",
  "india",
  "and",
  "the",
]);

const GEO_ONLY_TYPES = new Set([
  "locality",
  "political",
  "country",
  "administrative_area_level_1",
  "administrative_area_level_2",
  "postal_code",
  "premise",
  "street_address",
  "route",
]);

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function matchesTargetPlace(target: ConnectorTarget, candidate: PlaceCandidate): boolean {
  const types = candidate.types ?? [];
  if (
    types.length > 0 &&
    !types.includes("point_of_interest") &&
    !types.includes("establishment") &&
    types.some((t) => GEO_ONLY_TYPES.has(t))
  ) {
    return false;
  }

  const rawPlaceName = candidate.displayName?.text ?? "";
  if (!rawPlaceName.trim()) {
    return target.level !== "PRODUCT";
  }

  const cleanPlace = normalizeText(rawPlaceName);
  const allTokens = normalizeText(target.name)
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  if (allTokens.length === 0) return false;

  if (target.level === "PRODUCT") {
    const productTokens = allTokens.filter((t) => t.length >= 3);
    if (productTokens.length === 0) return false;
    const hits = productTokens.filter((t) => cleanPlace.includes(t)).length;
    const reqHits = productTokens.length <= 2 ? productTokens.length : Math.ceil(productTokens.length * 0.6);
    return hits >= reqHits;
  }

  const filtered = allTokens.filter((t) => !BRAND_STOP_TOKENS.has(t));
  const coreTokens = filtered.length > 0 ? filtered : allTokens;
  const hits = coreTokens.filter((t) => cleanPlace.includes(t)).length;
  const required = coreTokens.length <= 2 ? coreTokens.length : Math.ceil(coreTokens.length * 0.6);
  return hits >= Math.max(1, required);
}

function scoreHeadBranchCandidate(target: ConnectorTarget, candidate: PlaceCandidate): number {
  const name = normalizeText(candidate.displayName?.text ?? "");
  const addr = normalizeText(candidate.formattedAddress ?? "");
  const pType = normalizeText(candidate.primaryType ?? "");
  const allTypes = (candidate.types ?? []).map(normalizeText).join(" ");
  const textToCheck = `${name} ${addr}`;

  let score = 0;
  if (
    /\b(head office|corporate office|central office|headquarters|registered office|head branch|main branch|corporate house|corporate centre|corporate center|life tower|hq)\b/.test(
      textToCheck,
    )
  ) {
    score += 55;
  } else if (pType === "corporate office" || allTypes.includes("corporate office")) {
    score += 15;
  }

  if (/\b(recruitment|training|agent office|customer zone|satellite|atm|kiosk)\b/.test(name)) {
    score -= 60;
  }

  if (target.hqHint) {
    const hintTokens = normalizeText(target.hqHint)
      .split(/\s+/)
      .filter((t) => t.length >= 3);
    const hintHits = hintTokens.filter((t) => addr.includes(t) || name.includes(t)).length;
    if (hintHits > 0) {
      score += 25 + Math.min(15, hintHits * 5);
    }
  }

  if (target.hqCenter && candidate.location?.latitude != null && candidate.location?.longitude != null) {
    const dist = haversineKm(
      target.hqCenter.lat,
      target.hqCenter.lng,
      candidate.location.latitude,
      candidate.location.longitude,
    );
    if (dist <= 5) score += 50;
    else if (dist <= 25) score += 35;
    else if (dist <= 50) score += 20;
    else if (dist > 100) score -= 40;
  }

  const count = typeof candidate.userRatingCount === "number" ? candidate.userRatingCount : 0;
  score += count > 0 ? Math.min(40, Math.log10(count + 1) * 12) : -25;

  return score;
}

const BAYESIAN_PRIOR_MEAN = 3.0;
const BAYESIAN_PRIOR_WEIGHT = 30;
const THIN_SAMPLE_THRESHOLD = 30;

/**
 * Computes a review-count-weighted Bayesian average so small branches or thin overall
 * review counts shrink cleanly toward the prior mean instead of swinging the score.
 */
export function computeBayesianStarRating(
  branches: Array<{ rating: number; count: number }>,
  opts?: { priorMean?: number; priorWeight?: number; branchDampingK?: number },
): number | null {
  const valid = branches.filter(
    (b) => Number.isFinite(b.rating) && b.rating > 0 && Number.isFinite(b.count) && b.count > 0,
  );
  if (valid.length === 0) return null;

  const priorMean = opts?.priorMean ?? BAYESIAN_PRIOR_MEAN;
  const priorWeight = opts?.priorWeight ?? BAYESIAN_PRIOR_WEIGHT;
  const branchK = opts?.branchDampingK ?? 0;

  let weightedSum = 0;
  let totalWeight = 0;
  for (const b of valid) {
    const reliability = branchK > 0 ? b.count / (b.count + branchK) : 1;
    const effWeight = b.count * reliability;
    weightedSum += b.rating * effWeight;
    totalWeight += effWeight;
  }

  if (totalWeight <= 0) return null;
  const score = (priorWeight * priorMean + weightedSum) / (priorWeight + totalWeight);
  return Number(score.toFixed(2));
}

interface PlacesLocationFilter {
  locationRestriction?: {
    rectangle: {
      low: { latitude: number; longitude: number };
      high: { latitude: number; longitude: number };
    };
  };
  locationBias?: {
    circle: {
      center: { latitude: number; longitude: number };
      radius: number;
    };
  };
}

async function searchPlacesText(
  textQuery: string,
  apiKey: string,
  maxResultCount: number,
  geoFilter?: PlacesLocationFilter,
): Promise<{ ok: boolean; status: number; places: PlaceCandidate[] }> {
  const res = await fetch("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey,
      "X-Goog-FieldMask":
        "places.id,places.displayName,places.formattedAddress,places.location,places.rating,places.userRatingCount,places.primaryType,places.types,places.googleMapsUri",
    },
    body: JSON.stringify({
      textQuery,
      maxResultCount,
      ...(geoFilter?.locationRestriction ? { locationRestriction: geoFilter.locationRestriction } : {}),
      ...(geoFilter?.locationBias ? { locationBias: geoFilter.locationBias } : {}),
    }),
    signal: AbortSignal.timeout(8000),
  });

  if (!res.ok) {
    return { ok: false, status: res.status, places: [] };
  }

  const json = (await res.json()) as PlacesTextSearchResponse;
  return { ok: true, status: res.status, places: json.places ?? [] };
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function aggregateBranchesWithinRadius(args: {
  target: ConnectorTarget;
  apiKey: string;
  center: { lat: number; lng: number };
  radiusKm: number;
  primaryPlace: {
    id: string;
    rating?: number;
    userRatingCount?: number;
    location?: { latitude?: number; longitude?: number };
  };
}): Promise<{ rating: number | null; userRatingCount: number; branchCount: number } | null> {
  const { target, apiKey, center, radiusKm, primaryPlace } = args;
  const dLat = radiusKm / 111.32;
  const dLng = radiusKm / (111.32 * Math.max(0.2, Math.cos((center.lat * Math.PI) / 180)));

  const search = await searchPlacesText(target.name, apiKey, 20, {
    locationRestriction: {
      rectangle: {
        low: { latitude: center.lat - dLat, longitude: center.lng - dLng },
        high: { latitude: center.lat + dLat, longitude: center.lng + dLng },
      },
    },
  });
  if (!search.ok) return null;

  const byId = new Map<string, { rating: number; count: number }>();

  if (
    typeof primaryPlace.rating === "number" &&
    primaryPlace.rating > 0 &&
    typeof primaryPlace.userRatingCount === "number" &&
    primaryPlace.userRatingCount > 0
  ) {
    byId.set(primaryPlace.id, {
      rating: primaryPlace.rating,
      count: primaryPlace.userRatingCount,
    });
  }

  for (const p of search.places) {
    if (!p.id || !matchesTargetPlace(target, p)) continue;
    if (typeof p.rating !== "number" || p.rating <= 0 || !p.userRatingCount || p.userRatingCount <= 0) {
      continue;
    }
    const nameLower = (p.displayName?.text ?? "").toLowerCase();
    if (/\b(atm|kiosk)\b/.test(nameLower)) continue;

    if (p.location?.latitude != null && p.location?.longitude != null) {
      if (haversineKm(center.lat, center.lng, p.location.latitude, p.location.longitude) > radiusKm) {
        continue;
      }
    }

    byId.set(p.id, { rating: p.rating, count: p.userRatingCount });
  }

  if (byId.size === 0) return null;

  const entries = [...byId.values()];
  const totalCount = entries.reduce((acc, e) => acc + e.count, 0);
  const bayesianRating = computeBayesianStarRating(entries, {
    priorMean: BAYESIAN_PRIOR_MEAN,
    priorWeight: BAYESIAN_PRIOR_WEIGHT,
    branchDampingK: 10,
  });
  if (totalCount <= 0 || bayesianRating === null) return null;

  return {
    rating: bayesianRating,
    userRatingCount: totalCount,
    branchCount: byId.size,
  };
}

export class GoogleMapsAdapter implements SourceAdapter {
  readonly sourceId = "google_places";

  constructor(private readonly policy: SourcePolicy) {}

  isConfigured(env: AppEnv): boolean {
    return Boolean(env.GOOGLE_MAPS_API_KEY?.trim());
  }

  async collect(target: ConnectorTarget, env: AppEnv): Promise<ConnectorResult> {
    const apiKey = env.GOOGLE_MAPS_API_KEY?.trim();
    if (!apiKey) {
      return {
        sourceId: this.sourceId,
        configured: false,
        legalStatus: this.policy.legalStatus,
        fetchedCount: 0,
        reviews: [],
        displayItems: [],
        note: "GOOGLE_MAPS_API_KEY not configured; Google Maps skipped gracefully.",
      };
    }

    let placeId = target.googlePlaceId?.trim() || "";
    if (!placeId) {
      const isProduct = target.level === "PRODUCT";
      const primaryQuery = isProduct
        ? target.hqHint
          ? `${target.name} ${target.hqHint}`
          : target.name
        : target.hqHint
          ? `${target.name} ${target.hqHint} Head Office`
          : `${target.name} Head Office`;

      const hqBias: PlacesLocationFilter | undefined = target.hqCenter
        ? {
            locationBias: {
              circle: {
                center: { latitude: target.hqCenter.lat, longitude: target.hqCenter.lng },
                radius: 50000,
              },
            },
          }
        : undefined;

      const primarySearch = await searchPlacesText(primaryQuery, apiKey, isProduct ? 3 : 5, hqBias);
      if (!primarySearch.ok) {
        return {
          sourceId: this.sourceId,
          configured: true,
          legalStatus: this.policy.legalStatus,
          fetchedCount: 0,
          reviews: [],
          displayItems: [],
          note: `Google Places text search returned HTTP ${primarySearch.status}`,
        };
      }

      let candidates = primarySearch.places.filter((c) => Boolean(c.id) && matchesTargetPlace(target, c));

      if (!isProduct) {
        const bestSoFar = [...candidates].sort(
          (a, b) => scoreHeadBranchCandidate(target, b) - scoreHeadBranchCandidate(target, a),
        )[0];

        // If "Head Office" returned nothing or only an unreviewed listing, check broad brand name near HQ
        if (!bestSoFar || (bestSoFar.displayName?.text && (bestSoFar.userRatingCount ?? 0) === 0)) {
          const fallbackQuery = target.hqHint ? `${target.name} ${target.hqHint}` : target.name;
          const fallbackSearch = await searchPlacesText(fallbackQuery, apiKey, 5, hqBias);
          if (fallbackSearch.ok) {
            const seen = new Set(candidates.map((c) => c.id));
            for (const c of fallbackSearch.places) {
              if (c.id && !seen.has(c.id) && matchesTargetPlace(target, c)) {
                candidates.push(c);
                seen.add(c.id);
              }
            }
          }
        }
      }

      if (candidates.length > 0) {
        candidates.sort((a, b) => scoreHeadBranchCandidate(target, b) - scoreHeadBranchCandidate(target, a));
        placeId = candidates[0]?.id ?? "";
      }

      if (!placeId) {
        return {
          sourceId: this.sourceId,
          configured: true,
          legalStatus: this.policy.legalStatus,
          fetchedCount: 0,
          reviews: [],
          displayItems: [],
          note: "No matching Google Place ID found for entity.",
        };
      }
    }

    const detailsRes = await fetch(
      `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`,
      {
        method: "GET",
        headers: {
          "X-Goog-Api-Key": apiKey,
          "X-Goog-FieldMask":
            "id,displayName,formattedAddress,location,rating,userRatingCount,reviews,googleMapsUri",
        },
        signal: AbortSignal.timeout(8000),
      },
    );

    if (!detailsRes.ok) {
      return {
        sourceId: this.sourceId,
        configured: true,
        legalStatus: this.policy.legalStatus,
        fetchedCount: 0,
        reviews: [],
        displayItems: [],
        resolvedPlaceId: placeId,
        note: `Google Places details returned HTTP ${detailsRes.status}`,
      };
    }

    const details = (await detailsRes.json()) as PlacesDetailsResponse;
    const rawReviews = details.reviews ?? [];

    const displayItems: DisplayExternalReview[] = rawReviews.map((r, idx) => ({
      sourceId: this.sourceId,
      externalId: r.name || `${placeId}-rev-${idx}`,
      authorName: r.authorAttribution?.displayName || "Google Maps User",
      authorUri: r.authorAttribution?.uri,
      authorPhotoUri: r.authorAttribution?.photoUri,
      rating: r.rating,
      text: r.originalText?.text ?? r.text?.text ?? "",
      relativeTime: r.relativePublishTimeDescription,
      sourceUri: r.googleMapsUri ?? details.googleMapsUri,
    }));

    // Enforce Google Maps Terms / SourcePolicy: only emit scorable ExternalReview[] when APPROVED & allowStorage
    const mayStoreAndScore =
      this.policy.legalStatus === "APPROVED" && this.policy.allowStorage;

    const reviews: ExternalReview[] = mayStoreAndScore
      ? rawReviews.map((r, idx) => {
          const authorName = r.authorAttribution?.displayName || `gmaps-anon-${idx}`;
          return {
            sourceId: this.sourceId,
            externalId: r.name || `${placeId}-${idx}`,
            authorRef: createHash("sha256").update(authorName).digest("hex").slice(0, 16),
            rating: r.rating,
            text: r.originalText?.text ?? r.text?.text ?? "",
            postedAt: r.publishTime ? new Date(r.publishTime) : new Date(),
            url: r.googleMapsUri ?? details.googleMapsUri,
          };
        })
      : [];

    const fiveStarCount = rawReviews.filter((r) => typeof r.rating === "number" && r.rating >= 4.5).length;
    const lowStarCount = rawReviews.filter((r) => typeof r.rating === "number" && r.rating <= 2).length;

    const headBranchReviewCount =
      typeof details.userRatingCount === "number" ? details.userRatingCount : 0;
    const headBranchRating =
      typeof details.rating === "number" && headBranchReviewCount > 0
        ? computeBayesianStarRating([{ rating: details.rating, count: headBranchReviewCount }], {
            priorMean: BAYESIAN_PRIOR_MEAN,
            priorWeight: BAYESIAN_PRIOR_WEIGHT,
          })
        : null;

    const branchCenter =
      target.hqCenter ??
      (details.location?.latitude != null && details.location?.longitude != null
        ? { lat: details.location.latitude, lng: details.location.longitude }
        : null);

    const branchAggregate =
      target.level !== "PRODUCT" && branchCenter
        ? await aggregateBranchesWithinRadius({
            target,
            apiKey,
            center: branchCenter,
            radiusKm: 100,
            primaryPlace: {
              id: placeId,
              rating: details.rating,
              userRatingCount: details.userRatingCount,
              location: details.location,
            },
          })
        : null;

    const localRating = branchAggregate?.rating ?? null;
    const localReviewCount = branchAggregate?.userRatingCount ?? 0;

    const aggRating = localRating ?? headBranchRating;
    const aggCount = localReviewCount > 0 ? localReviewCount : headBranchReviewCount;

    return {
      sourceId: this.sourceId,
      configured: true,
      legalStatus: this.policy.legalStatus,
      fetchedCount: rawReviews.length,
      reviews,
      displayItems,
      resolvedPlaceId: placeId,
      aggregateSummary: {
        rating: aggRating,
        userRatingCount: aggCount,
        headBranchRating,
        headBranchReviewCount,
        localRating,
        localReviewCount,
        fiveStarCount,
        lowStarCount,
        sampleReviewCount: rawReviews.length,
        branchCount: branchAggregate?.branchCount ?? (aggCount > 0 ? 1 : 0),
        radiusKm: branchAggregate ? 100 : null,
        isThinSample: aggCount > 0 && aggCount < THIN_SAMPLE_THRESHOLD,
        googleMapsUri: details.googleMapsUri ?? null,
        displayName: details.displayName?.text ?? null,
        formattedAddress: details.formattedAddress ?? null,
      },
      note: mayStoreAndScore
        ? `Collected ${reviews.length} approved Google reviews.`
        : `Fetched ${displayItems.length} Google reviews for attributed display only (legalStatus=${this.policy.legalStatus}).`,
    };
  }
}
