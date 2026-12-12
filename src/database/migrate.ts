import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getEnv } from "../config/env.js";
import { createLogger } from "../config/logger.js";
import type { DbExecutor, DbManager } from "../types/index.js";
import { createDatabaseManager } from "./pool.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function splitSqlStatements(sql: string): string[] {
  return sql
    .split(/;\s*(?:\r?\n|$)/)
    .map((stmt) =>
      stmt
        .split(/\r?\n/)
        .filter((line) => !line.trimStart().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter((stmt) => stmt.length > 0);
}

async function applyMigrationsWithExecutor(
  tx: DbExecutor,
  resolvedDir: string,
): Promise<string[]> {
  if (tx.dialect === "postgres") {
    // Transaction-scoped advisory lock keeps everything on a single DB connection
    await tx.query("SELECT pg_advisory_xact_lock(72839104)");
    await tx.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename VARCHAR(255) PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
  } else {
    await tx.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename VARCHAR(255) PRIMARY KEY,
        applied_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }

  const appliedResult = await tx.query<{ filename: string }>(
    "SELECT filename FROM schema_migrations ORDER BY filename ASC",
  );
  const applied = new Set(appliedResult.rows.map((r) => r.filename));

  const files = fs
    .readdirSync(resolvedDir)
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));

  const newlyApplied: string[] = [];

  for (const file of files) {
    if (applied.has(file)) {
      continue;
    }
    const sql = fs.readFileSync(path.join(resolvedDir, file), "utf8");
    if (tx.dialect === "mysql") {
      for (const statement of splitSqlStatements(sql)) {
        await tx.query(statement);
      }
      await tx.query("INSERT INTO schema_migrations (filename) VALUES (?)", [file]);
    } else {
      await tx.query(sql);
      await tx.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [file]);
    }
    newlyApplied.push(file);
  }

  return newlyApplied;
}

export async function runMigrations(
  db: DbManager,
  migrationsDir?: string,
): Promise<string[]> {
  const resolvedDir =
    migrationsDir ??
    (db.dialect === "mysql"
      ? path.join(__dirname, "migrations", "mysql")
      : path.join(__dirname, "migrations"));

  return db.withTransaction((tx) => applyMigrationsWithExecutor(tx, resolvedDir));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = getEnv();
  const logger = createLogger(env.LOG_LEVEL);
  const db = createDatabaseManager(env, logger);

  runMigrations(db)
    .then((applied) => {
      logger.info("Migrations completed", { dialect: db.dialect, applied });
    })
    .catch((err: unknown) => {
      logger.error("Migration failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      process.exitCode = 1;
    })
    .finally(() => db.close());
}
