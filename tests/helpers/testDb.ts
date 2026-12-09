import { PGlite } from "@electric-sql/pglite";
import type { QueryResult, QueryResultRow } from "pg";
import { parseEnv, type AppEnv } from "../../src/config/env.js";
import { createLogger } from "../../src/config/logger.js";
import { runMigrations } from "../../src/database/migrate.js";
import { createDatabaseManager } from "../../src/database/pool.js";
import type { DbExecutor, DbManager } from "../../src/types/index.js";

export function createTestEnv(overrides: Record<string, string | undefined> = {}): AppEnv {
  return parseEnv({
    NODE_ENV: "test",
    PORT: "8080",
    LOG_LEVEL: "error",
    JWT_ACCESS_SECRET: "test-only-access-secret-minimum-32-chars-long!",
    CORS_ALLOWED_ORIGINS: "http://localhost:3001,http://localhost:3000",
    ...overrides,
  });
}

function createPgliteExecutor(client: PGlite): DbExecutor {
  return {
    dialect: "postgres",
    async query<T extends QueryResultRow = QueryResultRow>(
      text: string,
      params?: readonly unknown[],
    ): Promise<QueryResult<T>> {
      if (!params || params.length === 0) {
        const results = await client.exec(text);
        const last = results[results.length - 1];
        return {
          command: "",
          rowCount: last?.affectedRows ?? last?.rows.length ?? 0,
          oid: 0,
          fields: [],
          rows: (last?.rows ?? []) as T[],
        };
      }
      const res = await client.query<T>(text, [...params]);
      return {
        command: "",
        rowCount: res.affectedRows ?? res.rows.length,
        oid: 0,
        fields: [],
        rows: res.rows,
      };
    },
  };
}

export async function createTestDatabase(): Promise<DbManager> {
  const testDbUrl = process.env.TEST_DATABASE_URL;
  if (testDbUrl) {
    const env = createTestEnv({ DATABASE_URL: testDbUrl });
    const logger = createLogger("error");
    const db = createDatabaseManager(env, logger);
    await runMigrations(db);
    return db;
  }

  const pglite = new PGlite();
  await pglite.waitReady;
  const executor = createPgliteExecutor(pglite);

  const db: DbManager = {
    dialect: "postgres",
    query: executor.query,
    async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      return pglite.transaction(async (txClient) => {
        const txExec: DbExecutor = {
          dialect: "postgres",
          async query<R extends QueryResultRow = QueryResultRow>(
            text: string,
            params?: readonly unknown[],
          ): Promise<QueryResult<R>> {
            if (!params || params.length === 0) {
              const results = await txClient.exec(text);
              const last = results[results.length - 1];
              return {
                command: "",
                rowCount: last?.affectedRows ?? last?.rows.length ?? 0,
                oid: 0,
                fields: [],
                rows: (last?.rows ?? []) as R[],
              };
            }
            const res = await txClient.query<R>(text, [...params]);
            return {
              command: "",
              rowCount: res.affectedRows ?? res.rows.length,
              oid: 0,
              fields: [],
              rows: res.rows,
            };
          },
        };
        return fn(txExec);
      });
    },
    async ping(): Promise<{ ok: boolean; latencyMs: number }> {
      const started = performance.now();
      await pglite.query("SELECT 1");
      return { ok: true, latencyMs: Math.round(performance.now() - started) };
    },
    stats() {
      return { totalCount: 1, idleCount: 1, waitingCount: 0 };
    },
    async close(): Promise<void> {
      await pglite.close();
    },
  };

  await runMigrations(db);
  return db;
}
