import { Pool, type PoolConfig, type QueryResult, type QueryResultRow } from "pg";
import type { AppEnv } from "../config/env.js";
import type { StructuredLogger } from "../config/logger.js";
import type { DbExecutor, DbManager } from "../types/index.js";

function buildPoolConfig(env: AppEnv): PoolConfig {
  const base: PoolConfig = {
    max: env.DB_POOL_MAX,
    idleTimeoutMillis: env.DB_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: env.DB_CONNECTION_TIMEOUT_MS,
    statement_timeout: env.DB_STATEMENT_TIMEOUT_MS,
    allowExitOnIdle: env.NODE_ENV === "test",
  };

  if (env.CLOUD_SQL_CONNECTION_NAME) {
    return {
      ...base,
      host: `/cloudsql/${env.CLOUD_SQL_CONNECTION_NAME}`,
      database: env.DB_NAME,
      user: env.DB_USER,
      password: env.DB_PASSWORD,
    };
  }

  if (env.DATABASE_URL) {
    return {
      ...base,
      connectionString: env.DATABASE_URL,
      ...(env.DB_SSL ? { ssl: { rejectUnauthorized: true } } : {}),
    };
  }

  return {
    ...base,
    host: env.DB_HOST ?? "127.0.0.1",
    port: env.DB_PORT,
    database: env.DB_NAME,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    ...(env.DB_SSL ? { ssl: { rejectUnauthorized: true } } : {}),
  };
}

export function createDatabaseManager(env: AppEnv, logger: StructuredLogger): DbManager {
  const pool = new Pool(buildPoolConfig(env));

  pool.on("error", (err) => {
    logger.error("Unexpected PostgreSQL pool error", {
      error: err.message,
    });
  });

  return {
    async query<T extends QueryResultRow = QueryResultRow>(
      text: string,
      params?: readonly unknown[],
    ): Promise<QueryResult<T>> {
      const started = performance.now();
      const result = await pool.query<T>(text, params ? [...params] : undefined);
      const durationMs = Math.round(performance.now() - started);
      if (durationMs > 500) {
        logger.warn("Slow PostgreSQL query detected", {
          durationMs,
          rowCount: result.rowCount,
        });
      }
      return result;
    },

    async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const tx: DbExecutor = {
          query: <R extends QueryResultRow = QueryResultRow>(
            text: string,
            params?: readonly unknown[],
          ) => client.query<R>(text, params ? [...params] : undefined),
        };
        const value = await fn(tx);
        await client.query("COMMIT");
        return value;
      } catch (error) {
        await client.query("ROLLBACK").catch((rollbackErr: unknown) => {
          logger.error("Failed to rollback PostgreSQL transaction", {
            error: rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr),
          });
        });
        throw error;
      } finally {
        client.release();
      }
    },

    async ping(timeoutMs = 2000): Promise<{ ok: boolean; latencyMs: number }> {
      const started = performance.now();
      const timeoutPromise = new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error("DB ping timed out")), timeoutMs);
        timer.unref();
      });
      try {
        await Promise.race([pool.query("SELECT 1"), timeoutPromise]);
        return { ok: true, latencyMs: Math.round(performance.now() - started) };
      } catch {
        return { ok: false, latencyMs: Math.round(performance.now() - started) };
      }
    },

    stats() {
      return {
        totalCount: pool.totalCount,
        idleCount: pool.idleCount,
        waitingCount: pool.waitingCount,
      };
    },

    async close(): Promise<void> {
      await pool.end();
    },
  };
}
