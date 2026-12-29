import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { createLogger } from "../../src/config/logger.js";
import { seedAll } from "../../src/database/seed.js";
import { seedSafeGuardDemo } from "../../src/modules/trust-score/scripts/seedDemo.js";
import { computeBayesianStarRating } from "../../src/modules/trust-score/connectors/googleMaps.adapter.js";
import { computeCombinedTrustScore } from "../../src/modules/trust-score/trustScore.service.js";
import type { DbManager } from "../../src/types/index.js";
import { createTestDatabase, createTestEnv } from "../helpers/testDb.js";

describe("Trust Score Engine API & Multi-Source Collection", () => {
  let db: DbManager;
  const env = createTestEnv({
    RATE_LIMIT_MAX_REQUESTS: "500",
    GOOGLE_MAPS_API_KEY: "test-gmaps-key",
  });
  const logger = createLogger("error");
  const superAdminCreds = {
    email: "superadmin@trustvalue.ai",
    password: "SuperSecurePassword123!",
    fullName: "Super Admin",
  };

  let saToken = "";
  let editorToken = "";
  let filteredReviewId = "";

  beforeAll(async () => {
    db = await createTestDatabase();
    await seedAll(db, superAdminCreds);

    const app = createApp({ env, db, logger });
    const saLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: superAdminCreds.email, password: superAdminCreds.password });
    saToken = saLogin.body.data.accessToken as string;

    await request(app)
      .post("/api/v1/cms/users")
      .set("Authorization", `Bearer ${saToken}`)
      .send({
        email: "trust-editor@trustvalue.ai",
        password: "EditorPassword123!",
        fullName: "Trust Editor",
        role: "editor",
      });

    const edLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "trust-editor@trustvalue.ai", password: "EditorPassword123!" });
    editorToken = edLogin.body.data.accessToken as string;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await db.close();
  });

  it("upserts entity, serves public score, enforces RBAC on source policy, and processes verified vs duplicate user reviews", async () => {
    const app = createApp({ env, db, logger });

    const upsertRes = await request(app)
      .post("/api/v1/cms/trust-score/entities")
      .set("Authorization", `Bearer ${saToken}`)
      .send({
        slug: "safeguard-life",
        name: "SafeGuard Life",
        level: "BRAND",
        industry: "insurance",
        websiteUrl: "https://safeguard.example.com",
      });

    expect(upsertRes.status).toBe(200);
    expect(upsertRes.body.data.entity.slug).toBe("safeguard-life");

    // Editor cannot modify source legal policy (requires settings:manage)
    const forbiddenPolicy = await request(app)
      .patch("/api/v1/cms/trust-score/sources/google_places")
      .set("Authorization", `Bearer ${editorToken}`)
      .send({ legalStatus: "APPROVED", allowStorage: true });
    expect(forbiddenPolicy.status).toBe(403);

    // Unauthenticated user cannot submit review
    const unauthReview = await request(app)
      .post("/api/v1/trust-score/reviews")
      .send({
        entitySlug: "safeguard-life",
        rating: 5,
        body: "Great policy claim settlement within 5 days with zero issues.",
      });
    expect(unauthReview.status).toBe(401);

    // Verified concrete user review updates score
    const validReview = await request(app)
      .post("/api/v1/trust-score/reviews")
      .set("Authorization", `Bearer ${editorToken}`)
      .send({
        entitySlug: "safeguard-life",
        rating: 5,
        verification: "POLICY",
        body: "My family claim of $40,000 was settled within 4 days with helpful support and clear terms.",
      });
    expect(validReview.status).toBe(201);
    expect(validReview.body.data.status).toBe("VISIBLE");
    expect(validReview.body.data.extractedClaims).toBeGreaterThanOrEqual(1);
    expect(validReview.body.data.snapshot.score).toBeTypeOf("number");
    // Outside / low-volume verified user count cannot hit HIGH confidence
    expect(validReview.body.data.snapshot.confidence).toBe("LOW");

    const scoreAfterFirst = validReview.body.data.snapshot.score as number;

    // Exact duplicate text is flagged FILTERED with low authenticity and does not corrupt score
    const dupReview = await request(app)
      .post("/api/v1/trust-score/reviews")
      .set("Authorization", `Bearer ${editorToken}`)
      .send({
        entitySlug: "safeguard-life",
        rating: 1,
        verification: "EMAIL",
        body: "My family claim of $40,000 was settled within 4 days with helpful support and clear terms.",
      });
    expect(dupReview.status).toBe(201);
    expect(dupReview.body.data.status).toBe("FILTERED");
    expect(dupReview.body.data.flags).toContain("EXACT_DUPLICATE");
    expect(dupReview.body.data.snapshot.score).toBe(scoreAfterFirst);
    filteredReviewId = dupReview.body.data.reviewId as string;

    // Public read endpoint returns latest persisted entity + snapshot
    const publicRes = await request(app).get("/api/v1/public/trust-score/safeguard-life");
    expect(publicRes.status).toBe(200);
    expect(publicRes.body.data.snapshot.score).toBe(scoreAfterFirst);
  });

  it("collects Google Maps (DISPLAY_ONLY), Reddit RSS, and Web Pages JSON-LD while honoring SSRF & robots.txt", async () => {
    const app = createApp({ env, db, logger });

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes("places.googleapis.com/v1/places:searchText")) {
        return new Response(JSON.stringify({ places: [{ id: "ChIJTestSafeGuard123" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url.includes("places.googleapis.com/v1/places/ChIJTestSafeGuard123")) {
        return new Response(
          JSON.stringify({
            id: "ChIJTestSafeGuard123",
            rating: 4.3,
            googleMapsUri: "https://maps.google.com/?cid=123",
            reviews: [
              {
                name: "places/ChIJTestSafeGuard123/reviews/rev1",
                rating: 4,
                text: { text: "Smooth policy renewal process and polite agent." },
                authorAttribution: { displayName: "Aarav M.", uri: "https://maps.google.com/u/1" },
                relativePublishTimeDescription: "2 weeks ago",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.includes("reddit.com/search.rss")) {
        const rss = `<?xml version="1.0" encoding="UTF-8"?>
          <feed xmlns="http://www.w3.org/2005/Atom">
            <entry>
              <id>t3_reddit_991</id>
              <title>SafeGuard Life claim experience</title>
              <content>Submitted hospital bills and claim settled in 7 days with good customer support.</content>
              <author><name>/u/policyholder_in</name></author>
              <updated>2026-11-10T10:00:00Z</updated>
              <link href="https://www.reddit.com/r/IndiaInvestments/comments/991"/>
            </entry>
          </feed>`;
        return new Response(rss, { status: 200, headers: { "Content-Type": "application/atom+xml" } });
      }

      if (url === "https://safeguard.example.com/robots.txt") {
        return new Response("User-agent: *\nAllow: /\n", { status: 200 });
      }

      if (url === "https://safeguard.example.com" || url === "https://safeguard.example.com/") {
        const html = `<!doctype html><html><head><title>SafeGuard Life Reviews</title>
          <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "Organization",
            "name": "SafeGuard Life",
            "aggregateRating": { "@type": "AggregateRating", "ratingValue": 4.2, "bestRating": 5 }
          }
          </script></head><body>Verified independent review summary with claim processing details.</body></html>`;
        return new Response(html, { status: 200, headers: { "Content-Type": "text/html" } });
      }

      return new Response("Not found", { status: 404 });
    });

    vi.stubGlobal("fetch", fetchMock);

    const collectRes = await request(app)
      .post("/api/v1/cms/trust-score/entities/safeguard-life/collect")
      .set("Authorization", `Bearer ${saToken}`)
      .send({
        sources: ["google_places", "reddit", "web_pages"],
        webUrls: ["http://127.0.0.1:8080/internal-ssrf-test", "https://safeguard.example.com/"],
      });

    expect(collectRes.status).toBe(200);
    const { entity, sources, displayReviews, snapshot } = collectRes.body.data;

    // place_id saved permanently, but display reviews NOT saved to trust_reviews/evidence
    expect(displayReviews.length).toBeGreaterThanOrEqual(1);
    expect(displayReviews[0].authorName).toBe("Aarav M.");

    const gmapsSummary = sources.find((s: { sourceId: string }) => s.sourceId === "google_places");
    const redditSummary = sources.find((s: { sourceId: string }) => s.sourceId === "reddit");
    const webSummary = sources.find((s: { sourceId: string }) => s.sourceId === "web_pages");

    expect(gmapsSummary.legalStatus).toBe("DISPLAY_ONLY");
    expect(gmapsSummary.storedReviews).toBe(0);

    expect(redditSummary.legalStatus).toBe("APPROVED");
    expect(redditSummary.storedReviews).toBe(1);
    expect(redditSummary.storedEvidence).toBeGreaterThanOrEqual(1);

    // SSRF localhost URL must be skipped without calling fetch on 127.0.0.1
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining("127.0.0.1"),
      expect.anything(),
    );
    expect(webSummary.legalStatus).toBe("APPROVED");
    expect(webSummary.storedReviews).toBe(1);

    // Confirm entity now persisted google_place_id
    const publicEntity = await request(app).get(`/api/v1/public/trust-score/${entity.slug}`);
    expect(publicEntity.body.data.entity.google_place_id).toBe("ChIJTestSafeGuard123");
    expect(snapshot.confidence).toBe("LOW");

    // Self-improving calibration loop: inspect audit queue, label fake review, and run calibration
    const queueRes = await request(app)
      .get("/api/v1/cms/trust-score/audit-queue")
      .set("Authorization", `Bearer ${saToken}`);
    expect(queueRes.status).toBe(200);
    expect(queueRes.body.data.some((r: { id: string }) => r.id === filteredReviewId)).toBe(true);

    const labelRes = await request(app)
      .post(`/api/v1/cms/trust-score/audit-queue/${filteredReviewId}/label`)
      .set("Authorization", `Bearer ${saToken}`)
      .send({
        isFake: true,
        labeledClaims: [],
        notes: "Verified duplicate copy-paste spam",
      });
    expect(labelRes.status).toBe(201);

    const calRes = await request(app)
      .post("/api/v1/cms/trust-score/calibrate/run")
      .set("Authorization", `Bearer ${saToken}`)
      .send({ applyBiasUpdates: false });
    expect(calRes.status).toBe(200);
    expect(calRes.body.data.totalLabels).toBeGreaterThanOrEqual(1);
    expect(calRes.body.data.brierFake).toBeTypeOf("number");
  });

  it("supports directory search, explicit recompute, source policy listing, SafeGuard demo seed, and OpenAPI docs contract", async () => {
    const app = createApp({ env, db, logger });

    const sourcesRes = await request(app)
      .get("/api/v1/cms/trust-score/sources")
      .set("Authorization", `Bearer ${saToken}`);
    expect(sourcesRes.status).toBe(200);
    expect(sourcesRes.body.data.length).toBeGreaterThanOrEqual(6);

    const recomputeRes = await request(app)
      .post("/api/v1/cms/trust-score/entities/safeguard-life/recompute")
      .set("Authorization", `Bearer ${saToken}`);
    expect(recomputeRes.status).toBe(200);
    expect(recomputeRes.body.data.snapshot.score).toBeTypeOf("number");

    const listRes = await request(app).get(
      "/api/v1/public/trust-score?industry=insurance&search=SafeGuard",
    );
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.length).toBeGreaterThanOrEqual(1);
    expect(listRes.body.data[0].entity.slug).toBe("safeguard-life");
    expect(listRes.body.data[0].snapshot.score).toBeTypeOf("number");

    const demoResult = await seedSafeGuardDemo(db);
    expect(demoResult.entityId).toBeTruthy();
    expect(demoResult.score).toBeTypeOf("number");

    const openapiPath = path.resolve(process.cwd(), "docs", "openapi.json");
    const openapi = JSON.parse(fs.readFileSync(openapiPath, "utf8")) as {
      paths: Record<string, unknown>;
    };
    expect(openapi.paths["/api/v1/public/trust-score"]).toBeDefined();
    expect(openapi.paths["/api/v1/public/trust-score/reviews"]).toBeDefined();
    expect(openapi.paths["/api/v1/cms/trust-score/entities/{slug}/collect"]).toBeDefined();
    expect(openapi.paths["/api/v1/cms/trust-score/calibrate/run"]).toBeDefined();
  });

  it("allows public website star-only and auto-registered brand/product ratings without empty-body duplicate collision", async () => {
    const app = createApp({ env, db, logger });

    const firstStar = await request(app)
      .post("/api/v1/public/trust-score/reviews")
      .send({
        entitySlug: "click-2-protect-supreme",
        entityName: "Click 2 Protect Supreme",
        entityLevel: "PRODUCT",
        industry: "insurance",
        rating: 5,
        body: "",
        authorName: "Rohan S.",
        deviceFingerprint: "fp-user-1",
      });
    expect(firstStar.status).toBe(201);
    expect(firstStar.body.data.status).toBe("VISIBLE");

    const secondStar = await request(app)
      .post("/api/v1/public/trust-score/reviews")
      .send({
        entitySlug: "click-2-protect-supreme",
        entityName: "Click 2 Protect Supreme",
        entityLevel: "PRODUCT",
        industry: "insurance",
        rating: 4,
        body: "",
        authorName: "Meera K.",
        deviceFingerprint: "fp-user-2",
      });
    expect(secondStar.status).toBe(201);
    expect(secondStar.body.data.status).toBe("VISIBLE");
    expect(secondStar.body.data.flags).not.toContain("EXACT_DUPLICATE");

    const pub = await request(app).get("/api/v1/public/trust-score/click-2-protect-supreme");
    expect(pub.status).toBe(200);
    expect(pub.body.data.entity.level).toBe("PRODUCT");
    expect(pub.body.data.recentReviews.length).toBeGreaterThanOrEqual(2);
    expect(pub.body.data.trustValueReviewCount).toBeGreaterThanOrEqual(2);
  });

  it("syncs Google Places rating & count into SQL, applies 35 baseline + 50% Google weight + low-volume penalty, and blends user votes", async () => {
    // Pure combined formula checks
    const baseUnrated = computeCombinedTrustScore({
      tvRawScore: null,
      google: {
        googlePlaceId: null,
        googleRating: null,
        googleRatingCount: 0,
        googleFiveStarCount: 0,
        googleLowStarCount: 0,
        googleSampleCount: 0,
        googleMapsUri: null,
        googleDisplayName: null,
        googleSyncedAt: null,
      },
    });
    expect(baseUnrated).toBe(40);

    const lowVolumeScore = computeCombinedTrustScore({
      tvRawScore: null,
      google: {
        googlePlaceId: "p-small",
        googleRating: 4.7,
        googleRatingCount: 71,
        googleFiveStarCount: 2,
        googleLowStarCount: 0,
        googleSampleCount: 5,
        googleMapsUri: null,
        googleDisplayName: null,
        googleSyncedAt: null,
      },
    });
    const highVolumeScore = computeCombinedTrustScore({
      tvRawScore: null,
      google: {
        googlePlaceId: "p-big",
        googleRating: 4.7,
        googleRatingCount: 28670,
        googleFiveStarCount: 4,
        googleLowStarCount: 0,
        googleSampleCount: 5,
        googleMapsUri: null,
        googleDisplayName: null,
        googleSyncedAt: null,
      },
    });
    expect(lowVolumeScore).toBeLessThan(50);
    expect(lowVolumeScore).toBeLessThan(highVolumeScore);
    expect(highVolumeScore).toBeGreaterThan(60);
    expect(highVolumeScore).toBeLessThan(72);

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("places.googleapis.com/v1/places:searchText")) {
        return new Response(
          JSON.stringify({ places: [{ id: "ChIJHdfcLife123", displayName: { text: "HDFC Life" } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("places.googleapis.com/v1/places/ChIJHdfcLife123")) {
        return new Response(
          JSON.stringify({
            id: "ChIJHdfcLife123",
            displayName: { text: "HDFC Life" },
            rating: 4.7,
            userRatingCount: 28670,
            googleMapsUri: "https://maps.google.com/?cid=999",
            reviews: [
              { rating: 5, text: { text: "Fast settlement" }, authorAttribution: { displayName: "A" } },
              { rating: 5, text: { text: "Good service" }, authorAttribution: { displayName: "B" } },
              { rating: 5, text: { text: "Helpful" }, authorAttribution: { displayName: "C" } },
              { rating: 4, text: { text: "Clear terms" }, authorAttribution: { displayName: "D" } },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const app = createApp({ env, db, logger });
    const syncedRes = await request(app).get(
      "/api/v1/public/trust-score/hdfc-life?name=HDFC%20Life&level=BRAND&industry=insurance&sync=force",
    );
    expect(syncedRes.status).toBe(200);
    expect(syncedRes.body.data.google.googleRating).toBe(4.7);
    expect(syncedRes.body.data.google.googleRatingCount).toBe(28670);
    expect(syncedRes.body.data.snapshot.score).toBe(highVolumeScore);

    // User 1-star rating pulls score down cleanly; user 5-star pulls score up
    const downVote = await request(app)
      .post("/api/v1/public/trust-score/reviews")
      .send({
        entitySlug: "hdfc-life",
        rating: 1,
        body: "",
        authorName: "U1",
        deviceFingerprint: "fp-hdfc-down",
      });
    expect(downVote.status).toBe(201);
    expect(downVote.body.data.snapshot.score).toBeLessThan(highVolumeScore);
    expect(downVote.body.data.trustValueReviewCount).toBe(1);
  });

  it("prefers brand Head Branch Google listing over local branch and inherits Head Branch rating onto linked products", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("places.googleapis.com/v1/places:searchText")) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        expect(String(body.textQuery)).toContain("Head Office");
        return new Response(
          JSON.stringify({
            places: [
              {
                id: "ChIJRecruitmentStub",
                displayName: { text: "Apex Shield Insurance Main Recruitment office" },
                formattedAddress: "Suburban Office, Mumbai",
                primaryType: "corporate_office",
                types: ["corporate_office", "point_of_interest", "establishment"],
                rating: 4.5,
                userRatingCount: 8,
              },
              {
                id: "ChIJLocalBranch1",
                displayName: { text: "Apex Shield Insurance - Andheri West Branch" },
                formattedAddress: "Andheri West, Mumbai",
                types: ["insurance_agency", "point_of_interest", "establishment"],
                rating: 3.8,
                userRatingCount: 120,
              },
              {
                id: "ChIJHeadBranchHQ",
                displayName: { text: "Apex Shield Insurance Corporate Office" },
                formattedAddress: "Nariman Point, Mumbai, Maharashtra",
                primaryType: "corporate_office",
                types: ["corporate_office", "point_of_interest", "establishment"],
                rating: 4.6,
                userRatingCount: 950,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("places.googleapis.com/v1/places/ChIJHeadBranchHQ")) {
        return new Response(
          JSON.stringify({
            id: "ChIJHeadBranchHQ",
            displayName: { text: "Apex Shield Insurance Corporate Office" },
            formattedAddress: "Nariman Point, Mumbai, Maharashtra",
            rating: 4.6,
            userRatingCount: 950,
            googleMapsUri: "https://maps.google.com/?cid=hq950",
            reviews: [
              { rating: 5, text: { text: "Quick escalation support at head office." }, authorAttribution: { displayName: "A" } },
              { rating: 5, text: { text: "Smooth corporate claim resolution." }, authorAttribution: { displayName: "B" } },
              { rating: 5, text: { text: "Very responsive team." }, authorAttribution: { displayName: "C" } },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const app = createApp({ env, db, logger });
    const productRes = await request(app).get(
      "/api/v1/public/trust-score/apex-term-plus?name=Apex%20Term%20Plus&level=PRODUCT&industry=insurance&parentSlug=apex-shield&parentName=Apex%20Shield%20Insurance&sync=force",
    );

    expect(productRes.status).toBe(200);
    expect(productRes.body.data.google.googlePlaceId).toBe("ChIJHeadBranchHQ");
    expect(productRes.body.data.google.googleRating).toBe(4.5);
    expect(productRes.body.data.google.googleRatingCount).toBe(950);
    expect(productRes.body.data.google.googleScope).toBe("BRAND_HEAD_BRANCH");
    expect(productRes.body.data.google.googleBranchLabel).toBe("Apex Shield Insurance Head Branch");
    expect(productRes.body.data.google.googleFormattedAddress).toContain("Mumbai");
    expect(productRes.body.data.snapshot.score).toBeGreaterThan(55);
  });

  it("uses wikibase-sdk HQ coordinates and aggregates multi-branch Google ratings within 100 km", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes("wikidata.org/w/api.php") && url.includes("action=wbsearchentities")) {
        return new Response(
          JSON.stringify({ search: [{ id: "Q999001" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.includes("wikidata.org/w/api.php") && url.includes("ids=Q999001")) {
        return new Response(
          JSON.stringify({
            entities: {
              Q999001: {
                id: "Q999001",
                labels: { en: { value: "Meridian Life Assurance" } },
                descriptions: { en: { value: "Indian life insurance company" } },
                claims: {
                  P159: [{ type: "statement", rank: "normal", mainsnak: { snaktype: "value", property: "P159", datatype: "wikibase-item", datavalue: { type: "wikibase-entityid", value: { "entity-type": "item", "numeric-id": 1156, id: "Q1156" } } } }],
                  P17: [{ type: "statement", rank: "normal", mainsnak: { snaktype: "value", property: "P17", datatype: "wikibase-item", datavalue: { type: "wikibase-entityid", value: { "entity-type": "item", "numeric-id": 668, id: "Q668" } } } }],
                },
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.includes("wikidata.org/w/api.php") && url.includes("ids=Q1156")) {
        return new Response(
          JSON.stringify({
            entities: {
              Q1156: {
                id: "Q1156",
                labels: { en: { value: "Mumbai" } },
                claims: {
                  P625: [{ type: "statement", rank: "normal", mainsnak: { snaktype: "value", property: "P625", datatype: "globe-coordinate", datavalue: { type: "globecoordinate", value: { latitude: 19.076, longitude: 72.8777 } } } }],
                },
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.includes("places.googleapis.com/v1/places:searchText")) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (body.locationRestriction?.rectangle) {
          // 100 km multi-branch query around Mumbai HQ
          return new Response(
            JSON.stringify({
              places: [
                {
                  id: "ChIJMeridianHQ",
                  displayName: { text: "Meridian Life Assurance Head Office" },
                  location: { latitude: 19.076, longitude: 72.8777 },
                  rating: 4.5,
                  userRatingCount: 200,
                },
                {
                  id: "ChIJMeridianEast",
                  displayName: { text: "Meridian Life Assurance Thane Branch" },
                  location: { latitude: 19.2183, longitude: 72.9781 },
                  rating: 3.5,
                  userRatingCount: 800,
                },
                {
                  id: "ChIJMeridianTiny",
                  displayName: { text: "Meridian Life Assurance South Branch" },
                  location: { latitude: 19.1, longitude: 72.89 },
                  rating: 5.0,
                  userRatingCount: 3,
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            places: [
              {
                id: "ChIJMeridianHQ",
                displayName: { text: "Meridian Life Assurance Head Office" },
                formattedAddress: "Nariman Point, Mumbai",
                rating: 4.5,
                userRatingCount: 200,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.includes("places.googleapis.com/v1/places/ChIJMeridianHQ")) {
        return new Response(
          JSON.stringify({
            id: "ChIJMeridianHQ",
            displayName: { text: "Meridian Life Assurance Head Office" },
            formattedAddress: "Nariman Point, Mumbai",
            location: { latitude: 19.076, longitude: 72.8777 },
            rating: 4.5,
            userRatingCount: 200,
            googleMapsUri: "https://maps.google.com/?cid=meridian",
            reviews: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    // Thin-sample Bayesian guard: 5.0 stars on only 4 reviews shrinks cleanly toward 3.0 prior
    const thinSample = computeBayesianStarRating([{ rating: 5.0, count: 4 }]);
    expect(thinSample).toBeLessThan(3.4);

    const app = createApp({ env, db, logger });
    const res = await request(app).get(
      "/api/v1/public/trust-score/meridian-life?name=Meridian%20Life%20Assurance&level=BRAND&industry=insurance&sync=force",
    );

    expect(res.status).toBe(200);
    // Bayesian weighted avg across HQ (200 @ 4.5) + Thane (800 @ 3.5) + tiny (3 @ 5.0) = 3.7
    expect(res.body.data.google.googleRating).toBe(3.7);
    expect(res.body.data.google.googleRatingCount).toBe(1003);
    expect(res.body.data.google.googleHeadBranchRating).toBe(4.3);
    expect(res.body.data.google.googleHeadBranchReviewCount).toBe(200);
    expect(res.body.data.google.googleLocalRating).toBe(3.7);
    expect(res.body.data.google.googleLocalReviewCount).toBe(1003);
    expect(res.body.data.google.googleBranchCount).toBe(3);
    expect(res.body.data.google.googleRadiusKm).toBe(100);
    expect(res.body.data.google.googleIsThinSample).toBe(false);
    expect(res.body.data.google.wikidataId).toBe("Q999001");
    expect(res.body.data.google.wikidataHqLabel).toBe("Mumbai");
  });
});
