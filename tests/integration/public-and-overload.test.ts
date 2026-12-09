import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { createLogger } from "../../src/config/logger.js";
import { seedAll } from "../../src/database/seed.js";
import type { DbManager } from "../../src/types/index.js";
import { createTestDatabase, createTestEnv } from "../helpers/testDb.js";

describe("Phase 7 & 8: Public Read APIs & Overload Protection", () => {
  let db: DbManager;
  const env = createTestEnv({ RATE_LIMIT_MAX_REQUESTS: "500" });
  const logger = createLogger("error");
  const superAdminCreds = {
    email: "superadmin@trustvalue.ai",
    password: "SuperSecurePassword123!",
    fullName: "Super Admin",
  };

  beforeAll(async () => {
    db = await createTestDatabase();
    await seedAll(db, superAdminCreds);

    const app = createApp({ env, db, logger });
    const login = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: superAdminCreds.email, password: superAdminCreds.password });
    const token = login.body.data.accessToken as string;

    await request(app)
      .post("/api/v1/cms/sectors")
      .set("Authorization", `Bearer ${token}`)
      .send({ slug: "banking", name: "Banking", status: "published" });

    await request(app)
      .post("/api/v1/cms/sectors")
      .set("Authorization", `Bearer ${token}`)
      .send({ slug: "secret-draft-sector", name: "Draft Sector", status: "draft" });

    await request(app)
      .post("/api/v1/cms/blogs")
      .set("Authorization", `Bearer ${token}`)
      .send({
        slug: "published-guide",
        title: "Published Guide",
        sectorSlug: "banking",
        summary: "Public summary",
        body: "Public body",
        status: "published",
      });

    await request(app)
      .post("/api/v1/cms/blogs")
      .set("Authorization", `Bearer ${token}`)
      .send({
        slug: "internal-draft-blog",
        title: "Internal Draft Blog",
        sectorSlug: "banking",
        status: "draft",
      });
  });

  afterAll(async () => {
    await db.close();
  });

  it("exposes only published records on public endpoints and includes Cache-Control headers", async () => {
    const app = createApp({ env, db, logger });

    const sectorsRes = await request(app).get("/api/v1/public/sectors");
    expect(sectorsRes.status).toBe(200);
    expect(sectorsRes.headers["cache-control"]).toContain("public");
    const slugs = (sectorsRes.body.data as Array<{ slug: string; updated_by?: unknown }>).map(
      (s) => s.slug,
    );
    expect(slugs).toContain("banking");
    expect(slugs).not.toContain("secret-draft-sector");
    expect(sectorsRes.body.data[0].updated_by).toBeUndefined();

    // Draft blog is hidden (404) from public endpoint
    const draftBlogRes = await request(app).get("/api/v1/public/blogs/internal-draft-blog");
    expect(draftBlogRes.status).toBe(404);

    const pubBlogRes = await request(app).get("/api/v1/public/blogs/published-guide");
    expect(pubBlogRes.status).toBe(200);
    expect(pubBlogRes.body.data.title).toBe("Published Guide");
  });

  it("sheds traffic with 503 Retry-After when DB pool waiting queue is saturated", async () => {
    const saturatedDb: DbManager = {
      ...db,
      stats() {
        return { totalCount: 10, idleCount: 0, waitingCount: 40 };
      },
    };
    const app = createApp({ env, db: saturatedDb, logger });

    const res = await request(app).get("/api/v1/public/sectors");
    expect(res.status).toBe(503);
    expect(res.headers["retry-after"]).toBe("5");
    expect(res.body.code).toBe("SERVER_OVERLOADED");

    // Health check still responds so Cloud Run probes remain accurate
    const liveRes = await request(app).get("/health/live");
    expect(liveRes.status).toBe(200);
  });
});
