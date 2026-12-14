import dotenv from "dotenv";
import { z } from "zod";

dotenv.config({ quiet: true });

const booleanFromEnv = z
  .union([z.boolean(), z.string()])
  .transform((val) => {
    if (typeof val === "boolean") return val;
    return val.trim().toLowerCase() === "true" || val.trim() === "1";
  });

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
    TRUST_PROXY: booleanFromEnv.default(true),

    DATABASE_URL: z.string().trim().min(1).optional(),
    DB_DIALECT: z.enum(["postgres", "mysql"]).optional(),
    CLOUD_SQL_CONNECTION_NAME: z.string().trim().min(1).optional(),
    DB_HOST: z.string().trim().min(1).optional(),
    DB_PORT: z.coerce.number().int().min(1).max(65535).optional(),
    DB_NAME: z.string().trim().min(1).default("trustvalue"),
    DB_USER: z.string().trim().min(1).default("postgres"),
    DB_PASSWORD: z.string().optional(),
    DB_SSL: booleanFromEnv.default(false),
    DB_SSL_REJECT_UNAUTHORIZED: booleanFromEnv.default(true),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    DB_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300000).default(30000),
    DB_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(15000),
    DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(15000),

    JWT_ACCESS_SECRET: z
      .string()
      .min(32, "JWT_ACCESS_SECRET must be at least 32 characters long"),
    JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(900),
    JWT_ISSUER: z.string().trim().min(1).default("trustvalue-api"),
    JWT_AUDIENCE: z.string().trim().min(1).default("trustvalue-clients"),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),

    CORS_ALLOWED_ORIGINS: z
      .string()
      .default("http://localhost:3001,http://localhost:3000")
      .transform((v) =>
        v
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    COOKIE_SECURE: booleanFromEnv.optional(),
    COOKIE_SAME_SITE: z.enum(["lax", "strict", "none"]).default("lax"),
    COOKIE_DOMAIN: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : undefined)),

    REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(15000),
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
    RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(1).max(100000).default(120),
    AUTH_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(1).max(1000).default(10),

    FRONTEND_REVALIDATE_URL: z.string().trim().url().optional(),
    FRONTEND_REVALIDATE_SECRET: z.string().trim().optional(),

    // Trust Score Engine optional external connectors & LLM extraction
    GOOGLE_MAPS_API_KEY: z.string().trim().optional(),
    REDDIT_CLIENT_ID: z.string().trim().optional(),
    REDDIT_CLIENT_SECRET: z.string().trim().optional(),
    REDDIT_USER_AGENT: z.string().trim().default("TrustValueBot/1.0 (by /u/trustvalue)"),
    ANTHROPIC_API_KEY: z.string().trim().optional(),
    EXTRACT_MODEL: z.string().trim().optional(),

    SEED_SUPERADMIN_EMAIL: z.string().trim().email().default("superadmin@trustvalue.ai"),
    SEED_SUPERADMIN_PASSWORD: z.string().min(12).default("ChangeMeNow!12345"),
    SEED_SUPERADMIN_NAME: z.string().trim().min(2).default("TrustValue Super Admin"),
    AUTO_MIGRATE_AND_SEED: booleanFromEnv.default(false),
  })
  .superRefine((data, ctx) => {
    const hasDatabaseConfig = Boolean(
      data.DATABASE_URL || data.CLOUD_SQL_CONNECTION_NAME || data.DB_HOST,
    );
    if (!hasDatabaseConfig && data.NODE_ENV !== "test") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["DATABASE_URL"],
        message:
          "Database configuration missing: set DATABASE_URL, CLOUD_SQL_CONNECTION_NAME, or DB_HOST",
      });
    }
    if (data.CLOUD_SQL_CONNECTION_NAME && !data.DB_PASSWORD) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["DB_PASSWORD"],
        message: "DB_PASSWORD is required when connecting via CLOUD_SQL_CONNECTION_NAME",
      });
    }
    if (data.COOKIE_SAME_SITE === "none" && data.COOKIE_SECURE === false) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["COOKIE_SECURE"],
        message: "COOKIE_SECURE must be true when COOKIE_SAME_SITE is 'none'",
      });
    }
  });

export type AppEnv = Omit<z.infer<typeof envSchema>, "COOKIE_SECURE" | "DB_DIALECT" | "DB_PORT"> & {
  COOKIE_SECURE: boolean;
  DB_DIALECT: "postgres" | "mysql";
  DB_PORT: number;
};

export function parseEnv(raw: Record<string, string | undefined>): AppEnv {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((i) => `  - ${i.path.join(".") || "env"}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${formatted}`);
  }
  const value = parsed.data;
  const inferredDialect: "postgres" | "mysql" =
    value.DB_DIALECT ??
    (value.DATABASE_URL?.toLowerCase().startsWith("mysql://") ? "mysql" : "postgres");
  return {
    ...value,
    DB_DIALECT: inferredDialect,
    DB_PORT: value.DB_PORT ?? (inferredDialect === "mysql" ? 3306 : 5432),
    COOKIE_SECURE: value.COOKIE_SECURE ?? value.NODE_ENV === "production",
  };
}

let cachedEnv: AppEnv | null = null;

export function getEnv(): AppEnv {
  if (!cachedEnv) {
    cachedEnv = parseEnv(process.env);
  }
  return cachedEnv;
}

export function resetEnvCache(): void {
  cachedEnv = null;
}
