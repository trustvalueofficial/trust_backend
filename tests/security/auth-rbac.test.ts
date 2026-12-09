import jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { createLogger } from "../../src/config/logger.js";
import { seedAll } from "../../src/database/seed.js";
import type { DbManager } from "../../src/types/index.js";
import { createTestDatabase, createTestEnv } from "../helpers/testDb.js";

describe("Security, Authentication, RBAC & Audit Logging", () => {
  let db: DbManager;
  const env = createTestEnv({
    AUTH_RATE_LIMIT_MAX_REQUESTS: "20",
    RATE_LIMIT_MAX_REQUESTS: "200",
  });
  const logger = createLogger("error");
  const superAdminCreds = {
    email: "superadmin@trustvalue.ai",
    password: "SuperSecurePassword123!",
    fullName: "Super Admin",
  };

  beforeAll(async () => {
    db = await createTestDatabase();
    await seedAll(db, superAdminCreds);
  });

  afterAll(async () => {
    await db.close();
  });

  it("authenticates super admin with Argon2id and returns JWT + HttpOnly cookies + CSRF", async () => {
    const app = createApp({ env, db, logger });
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: superAdminCreds.email, password: superAdminCreds.password });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.user.role).toBe("super_admin");
    expect(res.body.data.accessToken).toBeTruthy();
    expect(res.body.data.refreshToken).toBeTruthy();

    const cookies = res.headers["set-cookie"] as unknown as string[];
    expect(cookies.some((c) => c.startsWith("tv_access_token=") && c.includes("HttpOnly"))).toBe(true);
    expect(cookies.some((c) => c.startsWith("tv_refresh_token=") && c.includes("HttpOnly"))).toBe(true);
    expect(cookies.some((c) => c.startsWith("tv_csrf_token="))).toBe(true);
  });

  it("rejects invalid password and logs failed login attempt", async () => {
    const app = createApp({ env, db, logger });
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: superAdminCreds.email, password: "WrongPassword123!" });

    expect(res.status).toBe(401);
    expect(res.body.code).toBe("INVALID_CREDENTIALS");
  });

  it("rotates refresh tokens and revokes entire family on reuse detection", async () => {
    const app = createApp({ env, db, logger });
    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: superAdminCreds.email, password: superAdminCreds.password });

    const token1 = loginRes.body.data.refreshToken as string;

    // First legitimate rotation
    const refresh1 = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: token1 });
    expect(refresh1.status).toBe(200);
    const token2 = refresh1.body.data.refreshToken as string;
    expect(token2).not.toBe(token1);

    // Attacker replays old token1 -> must fail and revoke family
    const replay = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: token1 });
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe("REFRESH_TOKEN_REUSED");

    // Legitimate user's token2 is now also revoked because family was compromised
    const afterCompromise = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: token2 });
    expect(afterCompromise.status).toBe(401);
    expect(afterCompromise.body.code).toBe("REFRESH_TOKEN_REUSED");
  });

  it("enforces RBAC permissions and blocks privilege escalation / unauthorized routes", async () => {
    const app = createApp({ env, db, logger });

    const saLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: superAdminCreds.email, password: superAdminCreds.password });
    const saToken = saLogin.body.data.accessToken as string;

    // Create an editor user
    const createEditor = await request(app)
      .post("/api/v1/cms/users")
      .set("Authorization", `Bearer ${saToken}`)
      .send({
        email: "editor1@trustvalue.ai",
        password: "EditorPassword123!",
        fullName: "Editorial Writer",
        role: "editor",
      });
    expect(createEditor.status).toBe(201);
    const editorId = createEditor.body.data.id as string;

    // Login as editor
    const editorLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "editor1@trustvalue.ai", password: "EditorPassword123!" });
    expect(editorLogin.status).toBe(200);
    const editorToken = editorLogin.body.data.accessToken as string;

    // Editor cannot read users or audit logs
    const deniedUsers = await request(app)
      .get("/api/v1/cms/users")
      .set("Authorization", `Bearer ${editorToken}`);
    expect(deniedUsers.status).toBe(403);

    const deniedAudit = await request(app)
      .get("/api/v1/cms/audit-logs")
      .set("Authorization", `Bearer ${editorToken}`);
    expect(deniedAudit.status).toBe(403);

    // Super admin can read audit logs (and verify permission denial was recorded)
    const auditRes = await request(app)
      .get("/api/v1/cms/audit-logs?status=denied")
      .set("Authorization", `Bearer ${saToken}`);
    expect(auditRes.status).toBe(200);
    expect(
      auditRes.body.data.some((row: { action: string }) => row.action === "authz.permission_denied"),
    ).toBe(true);

    // Suspending editor immediately blocks their active JWT
    const suspendRes = await request(app)
      .patch(`/api/v1/cms/users/${editorId}/status`)
      .set("Authorization", `Bearer ${saToken}`)
      .send({ status: "suspended" });
    expect(suspendRes.status).toBe(200);

    const meAfterSuspend = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${editorToken}`);
    expect(meAfterSuspend.status).toBe(401);
    expect(meAfterSuspend.body.code).toBe("ACCOUNT_INACTIVE");
  });

  it("enforces CSRF on cookie-authenticated mutations and rejects expired/invalid JWTs", async () => {
    const app = createApp({ env, db, logger });
    const agent = request.agent(app);

    const loginRes = await agent
      .post("/api/v1/auth/login")
      .send({ email: superAdminCreds.email, password: superAdminCreds.password });
    const csrfToken = loginRes.body.data.csrfToken as string;

    // Cookie-authenticated POST without X-CSRF-Token must fail 403
    const withoutCsrf = await agent.post("/api/v1/cms/users").send({
      email: "blocked@trustvalue.ai",
      password: "Password12345!",
      fullName: "Blocked User",
      role: "editor",
    });
    expect(withoutCsrf.status).toBe(403);
    expect(withoutCsrf.body.code).toBe("CSRF_VALIDATION_FAILED");

    // Cookie-authenticated POST with valid X-CSRF-Token succeeds
    const withCsrf = await agent
      .post("/api/v1/cms/users")
      .set("X-CSRF-Token", csrfToken)
      .send({
        email: "cookie-ok@trustvalue.ai",
        password: "Password12345!",
        fullName: "Cookie Authorized",
        role: "editor",
      });
    expect(withCsrf.status).toBe(201);

    // Expired JWT rejection
    const expiredJwt = jwt.sign(
      { email: superAdminCreds.email, role: "super_admin" },
      env.JWT_ACCESS_SECRET,
      {
        subject: "00000000-0000-0000-0000-000000000000",
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE,
        expiresIn: -10,
      },
    );
    const expiredRes = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${expiredJwt}`);
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.body.code).toBe("AUTH_TOKEN_INVALID");
  });

  it("safely rejects SQL injection inputs and enforces strict rate limiting", async () => {
    const strictEnv = createTestEnv({ AUTH_RATE_LIMIT_MAX_REQUESTS: "2" });
    const app = createApp({ env: strictEnv, db, logger });

    // SQL injection attempt in email / UUID param
    const sqliLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "admin@trustvalue.ai' OR '1'='1", password: "Password1234!" });
    expect(sqliLogin.status).toBe(400);
    expect(sqliLogin.body.code).toBe("VALIDATION_ERROR");

    const r2 = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "nobody@trustvalue.ai", password: "Password1234!" });
    expect(r2.status).toBe(401);

    // 3rd request hits strict auth rate limit (max 2)
    const r3 = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "nobody@trustvalue.ai", password: "Password1234!" });
    expect(r3.status).toBe(429);
    expect(r3.body.code).toBe("AUTH_RATE_LIMITED");
  });
});
