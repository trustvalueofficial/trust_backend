import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { createLogger } from "../../src/config/logger.js";
import { seedAll } from "../../src/database/seed.js";
import type { DbManager } from "../../src/types/index.js";
import { createTestDatabase, createTestEnv } from "../helpers/testDb.js";

describe("Phase 5 CMS Content APIs & Editorial Governance", () => {
  let db: DbManager;
  const env = createTestEnv({ RATE_LIMIT_MAX_REQUESTS: "500" });
  const logger = createLogger("error");
  const superAdminCreds = {
    email: "superadmin@trustvalue.ai",
    password: "SuperSecurePassword123!",
    fullName: "Super Admin",
  };

  let saToken = "";
  let editorToken = "";
  let managerToken = "";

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
        email: "editor@trustvalue.ai",
        password: "EditorPassword123!",
        fullName: "CMS Editor",
        role: "editor",
      });

    await request(app)
      .post("/api/v1/cms/users")
      .set("Authorization", `Bearer ${saToken}`)
      .send({
        email: "manager@trustvalue.ai",
        password: "ManagerPassword123!",
        fullName: "Content Manager",
        role: "content_manager",
      });

    const edLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "editor@trustvalue.ai", password: "EditorPassword123!" });
    editorToken = edLogin.body.data.accessToken as string;

    const mgrLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "manager@trustvalue.ai", password: "ManagerPassword123!" });
    managerToken = mgrLogin.body.data.accessToken as string;
  });

  afterAll(async () => {
    await db.close();
  });

  it("enforces draft vs publish workflow across editor and content_manager roles", async () => {
    const app = createApp({ env, db, logger });

    // Editor cannot publish a sector directly
    const directPublishAttempt = await request(app)
      .post("/api/v1/cms/sectors")
      .set("Authorization", `Bearer ${editorToken}`)
      .send({
        slug: "insurance",
        name: "Life & Health Insurance",
        status: "published",
      });
    expect(directPublishAttempt.status).toBe(403);
    expect(directPublishAttempt.body.code).toBe("PUBLISH_PERMISSION_REQUIRED");

    // Editor creates draft sector
    const createDraft = await request(app)
      .post("/api/v1/cms/sectors")
      .set("Authorization", `Bearer ${editorToken}`)
      .send({
        slug: "insurance",
        name: "Life & Health Insurance",
        icon: "Shield",
        description: "Audited insurance policies and claim ratios",
        status: "draft",
        config: { maxCategoryDepth: 2 },
      });
    expect(createDraft.status).toBe(201);
    expect(createDraft.body.data.status).toBe("draft");

    // Editor cannot call /publish endpoint
    const editorPublish = await request(app)
      .post("/api/v1/cms/sectors/insurance/publish")
      .set("Authorization", `Bearer ${editorToken}`);
    expect(editorPublish.status).toBe(403);

    // Content Manager publishes sector
    const mgrPublish = await request(app)
      .post("/api/v1/cms/sectors/insurance/publish")
      .set("Authorization", `Bearer ${managerToken}`);
    expect(mgrPublish.status).toBe(200);
    expect(mgrPublish.body.data.status).toBe("published");
    expect(mgrPublish.body.data.published_at).toBeTruthy();
  });

  it("manages providers, offerings, and blogs with relational constraints and audit logs", async () => {
    const app = createApp({ env, db, logger });

    // Create provider
    const providerRes = await request(app)
      .post("/api/v1/cms/providers")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({
        slug: "hdfc-life",
        name: "HDFC Life Insurance",
        primarySectorSlug: "insurance",
        status: "published",
        profile: { registration: "IRDAI-101", trustScore: 88.5 },
      });
    expect(providerRes.status).toBe(201);

    // Offering with non-existent provider fails cleanly with 400 FOREIGN_KEY_VIOLATION
    const badOffering = await request(app)
      .post("/api/v1/cms/offerings")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({
        slug: "unknown-plan",
        name: "Unknown Plan",
        providerSlug: "missing-provider",
        sectorSlug: "insurance",
        categorySlug: "term-insurance",
      });
    expect(badOffering.status).toBe(400);
    expect(badOffering.body.code).toBe("FOREIGN_KEY_VIOLATION");

    // Valid offering succeeds
    const goodOffering = await request(app)
      .post("/api/v1/cms/offerings")
      .set("Authorization", `Bearer ${managerToken}`)
      .send({
        slug: "click-2-protect-super",
        name: "Click 2 Protect Super",
        providerSlug: "hdfc-life",
        sectorSlug: "insurance",
        categorySlug: "term-insurance",
        status: "published",
        attributes: { claimSettlementRatio: 99.5 },
      });
    expect(goodOffering.status).toBe(201);

    // Create & search blogs
    await request(app)
      .post("/api/v1/cms/blogs")
      .set("Authorization", `Bearer ${editorToken}`)
      .send({
        slug: "irdai-3-year-rule",
        title: "IRDAI 3-Year Incontestability Rule Explained",
        sectorSlug: "insurance",
        summary: "Statutory protection for policyholders",
        body: "# Section 45\nDetailed breakdown...",
        status: "in_review",
      });

    const listBlogs = await request(app)
      .get("/api/v1/cms/blogs?search=IRDAI&status=in_review")
      .set("Authorization", `Bearer ${editorToken}`);
    expect(listBlogs.status).toBe(200);
    expect(listBlogs.body.data).toHaveLength(1);
    expect(listBlogs.body.meta.total).toBe(1);

    // Verify audit trail captured CMS operations
    const auditLogs = await request(app)
      .get("/api/v1/cms/audit-logs?resourceType=sector")
      .set("Authorization", `Bearer ${saToken}`);
    expect(auditLogs.status).toBe(200);
    expect(auditLogs.body.data.length).toBeGreaterThanOrEqual(2);
  });
});
