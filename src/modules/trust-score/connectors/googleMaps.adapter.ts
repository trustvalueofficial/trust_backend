import { createHash } from "node:crypto";
import type { AppEnv } from "../../../config/env.js";
import type { ExternalReview, SourcePolicy } from "../engine/ingest.js";
import type {
  ConnectorResult,
  ConnectorTarget,
  DisplayExternalReview,
  SourceAdapter,
} from "./types.js";

interface PlacesTextSearchResponse {
  places?: Array<{ id?: string }>;
}

interface PlacesDetailsResponse {
  id?: string;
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
      const searchRes = await fetch("https://places.googleapis.com/v1/places:searchText", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": apiKey,
          "X-Goog-FieldMask": "places.id",
        },
        body: JSON.stringify({
          textQuery: target.name,
          maxResultCount: 1,
        }),
        signal: AbortSignal.timeout(8000),
      });

      if (!searchRes.ok) {
        return {
          sourceId: this.sourceId,
          configured: true,
          legalStatus: this.policy.legalStatus,
          fetchedCount: 0,
          reviews: [],
          displayItems: [],
          note: `Google Places text search returned HTTP ${searchRes.status}`,
        };
      }

      const searchJson = (await searchRes.json()) as PlacesTextSearchResponse;
      placeId = searchJson.places?.[0]?.id ?? "";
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
          "X-Goog-FieldMask": "id,displayName,rating,userRatingCount,reviews,googleMapsUri",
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

    return {
      sourceId: this.sourceId,
      configured: true,
      legalStatus: this.policy.legalStatus,
      fetchedCount: rawReviews.length,
      reviews,
      displayItems,
      resolvedPlaceId: placeId,
      note: mayStoreAndScore
        ? `Collected ${reviews.length} approved Google reviews.`
        : `Fetched ${displayItems.length} Google reviews for attributed display only (legalStatus=${this.policy.legalStatus}).`,
    };
  }
}
