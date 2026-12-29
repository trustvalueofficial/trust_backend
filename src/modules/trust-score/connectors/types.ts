import type { AppEnv } from "../../../config/env.js";
import type { ExternalReview, LegalStatus } from "../engine/ingest.js";

export interface ConnectorTarget {
  entityId: string;
  slug: string;
  name: string;
  industry: string;
  level?: "BRAND" | "PRODUCT" | "CATEGORY" | "ORG";
  hqHint?: string | null;
  hqCenter?: { lat: number; lng: number; label?: string | null } | null;
  googlePlaceId?: string | null;
  websiteUrl?: string | null;
  webUrls?: string[];
  redditQuery?: string;
}

export interface DisplayExternalReview {
  sourceId: string;
  externalId: string;
  authorName: string;
  authorUri?: string;
  authorPhotoUri?: string;
  rating?: number;
  text: string;
  relativeTime?: string;
  sourceUri?: string;
}

export interface GooglePlaceAggregateSummary {
  rating: number | null;
  userRatingCount: number;
  headBranchRating: number | null;
  headBranchReviewCount: number;
  localRating: number | null;
  localReviewCount: number;
  fiveStarCount: number;
  lowStarCount: number;
  sampleReviewCount: number;
  branchCount?: number;
  radiusKm?: number | null;
  isThinSample?: boolean;
  googleMapsUri?: string | null;
  displayName?: string | null;
  formattedAddress?: string | null;
}

export interface ConnectorResult {
  sourceId: string;
  configured: boolean;
  legalStatus: LegalStatus;
  fetchedCount: number;
  reviews: ExternalReview[];
  displayItems: DisplayExternalReview[];
  resolvedPlaceId?: string;
  aggregateSummary?: GooglePlaceAggregateSummary;
  note?: string;
}

export interface SourceAdapter {
  readonly sourceId: string;
  isConfigured(env: AppEnv): boolean;
  collect(target: ConnectorTarget, env: AppEnv, since?: Date): Promise<ConnectorResult>;
}
