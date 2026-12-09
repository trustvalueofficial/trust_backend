import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { createLogger } from "../../src/config/logger.js";
import type { DbManager } from "../../src/types/index.js";
import { createTestDatabase, createTestEnv } from "../helpers/testDb.js";

describe("Foundation health, migrations & error handling", () => {
  let db: DbManager;
  let shuttingDown = false;

  beforeAll(async () => {
    db = await createTestDatabase();
  });

  afterAll(async () => {
    await db.close();
  });

  it("returns 200 on /health/live and sets X-Request-Id", async () => {
    const app = createApp({
      env: createTestEnv(),
      db,
      logger: createLogger("error"),
      getIsShuttingDown: () => shuttingDown,
    });

    const res = await request(app).get("/health/live");
    expect(res.status).toBe(200);
    expect(res.headers["x-request-id"]).toBeTruthy();
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe("alive");
  });

  it("returns 200 on /health/ready with database up and applied migrations", async () => {
    const app = createApp({
      env: createTestEnv(),
      db,
      logger: createLogger("error"),
    });

    const res = await request(app).get("/health/ready");
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.database).toBe("up");

    const migrations = await db.query<{ filename: string }>(
      "SELECT filename FROM schema_migrations",
    );
    expect(migrations.rows.map((r) => r.filename)).toContain(
      "001_initial_auth_rbac_audit.sql",
    );
  });

  it("returns 503 during graceful shutdown", async () => {
    shuttingDown = true;
    const app = createApp({
      env: createTestEnv(),
      db,
      logger: createLogger("error"),
      getIsShuttingDown: () => shuttingDown,
    });

    const res = await request(app).get("/health/ready");
    shuttingDown = false;
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("SHUTTING_DOWN");
  });

  it("returns uniform 404 envelope for unknown routes", async () => {
    const app = createApp({
      env: createTestEnv(),
      db,
      logger: createLogger("error"),
    });

    const res = await request(app).get("/api/v1/does-not-exist");
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe("ROUTE_NOT_FOUND");
  });
});
