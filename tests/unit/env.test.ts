import { describe, expect, it } from "vitest";
import { parseEnv } from "../../src/config/env.js";

describe("Environment configuration validation", () => {
  it("accepts valid PostgreSQL configuration", () => {
    const env = parseEnv({
      NODE_ENV: "production",
      PORT: "8080",
      CLOUD_SQL_CONNECTION_NAME: "cs-project-4qyh9r0o:us-east1:trustscore123",
      DB_NAME: "trustvalue",
      DB_USER: "trustvalue_app",
      DB_PASSWORD: "super-secret-db-password",
      JWT_ACCESS_SECRET: "a-very-secure-jwt-secret-with-at-least-32-chars",
      CORS_ALLOWED_ORIGINS: "https://cms.trustvalue.ai, https://trustvalue.ai",
    });

    expect(env.NODE_ENV).toBe("production");
    expect(env.COOKIE_SECURE).toBe(true);
    expect(env.CORS_ALLOWED_ORIGINS).toEqual([
      "https://cms.trustvalue.ai",
      "https://trustvalue.ai",
    ]);
  });

  it("rejects weak JWT_ACCESS_SECRET", () => {
    expect(() =>
      parseEnv({
        NODE_ENV: "development",
        DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/trustvalue",
        JWT_ACCESS_SECRET: "too-short",
      }),
    ).toThrow(/JWT_ACCESS_SECRET/);
  });

  it("rejects missing database config outside test environment", () => {
    expect(() =>
      parseEnv({
        NODE_ENV: "production",
        JWT_ACCESS_SECRET: "a-very-secure-jwt-secret-with-at-least-32-chars",
      }),
    ).toThrow(/Database configuration missing/);
  });
});
