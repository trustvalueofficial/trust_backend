import mysql, { type Pool as MysqlPool, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import { Pool, type PoolConfig, type QueryResult, type QueryResultRow } from "pg";
import type { AppEnv } from "../config/env.js";
import type { StructuredLogger } from "../config/logger.js";
import type { DbExecutor, DbManager } from "../types/index.js";

function buildPgPoolConfig(env: AppEnv): PoolConfig {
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
      ...(env.DB_SSL ? { ssl: { rejectUnauthorized: env.DB_SSL_REJECT_UNAUTHORIZED } } : {}),
    };
  }

  return {
    ...base,
    host: env.DB_HOST ?? "127.0.0.1",
    port: env.DB_PORT,
    database: env.DB_NAME,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    ...(env.DB_SSL ? { ssl: { rejectUnauthorized: env.DB_SSL_REJECT_UNAUTHORIZED } } : {}),
  };
}

function buildMysqlPool(env: AppEnv): MysqlPool {
  if (env.DATABASE_URL) {
    return mysql.createPool({
      uri: env.DATABASE_URL,
      connectionLimit: env.DB_POOL_MAX,
      connectTimeout: env.DB_CONNECTION_TIMEOUT_MS,
      waitForConnections: true,
      queueLimit: 0,
      timezone: "Z",
      dateStrings: true,
    });
  }

  return mysql.createPool({
    host: env.DB_HOST ?? "127.0.0.1",
    port: env.DB_PORT,
    database: env.DB_NAME,
    user: env.DB_USER,
    password: env.DB_PASSWORD ?? "",
    connectionLimit: env.DB_POOL_MAX,
    connectTimeout: env.DB_CONNECTION_TIMEOUT_MS,
    waitForConnections: true,
    queueLimit: 0,
    timezone: "Z",
    dateStrings: true,
  });
}

function normalizeMysqlResult<T extends QueryResultRow>(
  result: RowDataPacket[] | ResultSetHeader,
): QueryResult<T> {
  if (Array.isArray(result)) {
    return {
      command: "SELECT",
      rowCount: result.length,
      oid: 0,
      fields: [],
      rows: result as unknown as T[],
    };
  }
  return {
    command: "MUTATE",
    rowCount: result.affectedRows ?? 0,
    oid: 0,
    fields: [],
    rows: [] as T[],
  };
}

function createMysqlManager(env: AppEnv, logger: StructuredLogger): DbManager {
  const pool = buildMysqlPool(env);

  return {
    dialect: "mysql",

    async query<T extends QueryResultRow = QueryResultRow>(
      text: string,
      params?: readonly unknown[],
    ): Promise<QueryResult<T>> {
      const started = performance.now();
      const [rows] = await pool.query<RowDataPacket[] | ResultSetHeader>(
        text,
        params ? [...params] : undefined,
      );
      const durationMs = Math.round(performance.now() - started);
      if (durationMs > 500) {
        logger.warn("Slow MySQL/MariaDB query detected", { durationMs });
      }
      return normalizeMysqlResult<T>(rows);
    },

    async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const tx: DbExecutor = {
          dialect: "mysql",
          async query<R extends QueryResultRow = QueryResultRow>(
            text: string,
            params?: readonly unknown[],
          ): Promise<QueryResult<R>> {
            const [rows] = await conn.query<RowDataPacket[] | ResultSetHeader>(
              text,
              params ? [...params] : undefined,
            );
            return normalizeMysqlResult<R>(rows);
          },
        };
        const value = await fn(tx);
        await conn.commit();
        return value;
      } catch (error) {
        await conn.rollback().catch((rollbackErr: unknown) => {
          logger.error("Failed to rollback MySQL transaction", {
            error: rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr),
          });
        });
        throw error;
      } finally {
        conn.release();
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
      } catch (err) {
        logger.error("Database readiness ping failed", {
          dialect: "mysql",
          error: err instanceof Error ? err.message : String(err),
        });
        return { ok: false, latencyMs: Math.round(performance.now() - started) };
      }
    },

    stats() {
      const internal = pool as unknown as {
        pool?: { _allConnections?: unknown[]; _freeConnections?: unknown[]; _connectionQueue?: unknown[] };
      };
      return {
        totalCount: internal.pool?._allConnections?.length ?? 0,
        idleCount: internal.pool?._freeConnections?.length ?? 0,
        waitingCount: internal.pool?._connectionQueue?.length ?? 0,
      };
    },

    async close(): Promise<void> {
      await pool.end();
    },
  };
}

export function createDatabaseManager(env: AppEnv, logger: StructuredLogger): DbManager {
  if (env.DB_DIALECT === "mysql") {
    return createMysqlManager(env, logger);
  }

  const pool = new Pool(buildPgPoolConfig(env));

  pool.on("error", (err) => {
    logger.error("Unexpected PostgreSQL pool error", {
      error: err.message,
    });
  });

  return {
    dialect: "postgres",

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
          dialect: "postgres",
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
      } catch (err) {
        logger.error("Database readiness ping failed", {
          dialect: "postgres",
          error: err instanceof Error ? err.message : String(err),
        });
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
