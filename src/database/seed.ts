import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getEnv } from "../config/env.js";
import { createLogger } from "../config/logger.js";
import type { DbExecutor, DbManager, RoleName } from "../types/index.js";
import { hashPassword } from "../utils/security.js";
import { seedTrustScoreDefaults } from "../modules/trust-score/trustScore.repository.js";
import { runMigrations } from "./migrate.js";
import { createDatabaseManager } from "./pool.js";

export const SYSTEM_PERMISSIONS: ReadonlyArray<{ key: string; description: string }> = [
  { key: "users:read", description: "View CMS and administrative users" },
  { key: "users:write", description: "Create, update roles, and suspend/activate users" },
  { key: "roles:read", description: "View system roles and permissions" },
  { key: "roles:write", description: "Modify role permission assignments" },
  { key: "audit:read", description: "Read immutable audit logs" },
  { key: "content:read", description: "Read draft and published CMS content" },
  { key: "content:write", description: "Create and edit draft CMS content" },
  { key: "content:publish", description: "Approve and publish CMS content" },
  { key: "content:delete", description: "Archive or delete CMS content" },
  { key: "content:moderate", description: "Moderate reviews, disputes, and flags" },
  { key: "settings:manage", description: "Manage system and integration settings" },
];

export const SYSTEM_ROLES: Record<
  RoleName,
  { description: string; permissions: readonly string[] }
> = {
  super_admin: {
    description: "Full platform administration, security governance, and schema control",
    permissions: SYSTEM_PERMISSIONS.map((p) => p.key),
  },
  admin: {
    description: "Operational administrator with content publishing, user, and audit access",
    permissions: [
      "users:read",
      "users:write",
      "roles:read",
      "audit:read",
      "content:read",
      "content:write",
      "content:publish",
      "content:delete",
      "content:moderate",
    ],
  },
  content_manager: {
    description: "Manages content lifecycle and publishing without user/security administration",
    permissions: ["content:read", "content:write", "content:publish", "content:delete"],
  },
  editor: {
    description: "Creates and revises draft content for review",
    permissions: ["content:read", "content:write"],
  },
  moderator: {
    description: "Reviews user submissions, flags, and audit records",
    permissions: ["content:read", "content:moderate", "audit:read"],
  },
};

export async function seedRbacDefaults(db: DbExecutor): Promise<void> {
  if (db.dialect === "mysql") {
    for (const perm of SYSTEM_PERMISSIONS) {
      await db.query(
        `INSERT INTO permissions (id, \`key\`, description)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE description = VALUES(description)`,
        [randomUUID(), perm.key, perm.description],
      );
    }

    for (const [roleName, def] of Object.entries(SYSTEM_ROLES) as Array<
      [RoleName, { description: string; permissions: readonly string[] }]
    >) {
      await db.query(
        `INSERT INTO roles (id, name, description, is_system)
         VALUES (?, ?, ?, TRUE)
         ON DUPLICATE KEY UPDATE description = VALUES(description)`,
        [randomUUID(), roleName, def.description],
      );
      const roleRes = await db.query<{ id: string }>(
        "SELECT id FROM roles WHERE name = ?",
        [roleName],
      );
      const roleId = roleRes.rows[0]?.id;
      if (!roleId) continue;

      const placeholders = def.permissions.map(() => "?").join(", ");
      await db.query(
        `INSERT IGNORE INTO role_permissions (role_id, permission_id)
         SELECT ?, p.id
         FROM permissions p
         WHERE p.\`key\` IN (${placeholders})`,
        [roleId, ...def.permissions],
      );
    }
    return;
  }

  for (const perm of SYSTEM_PERMISSIONS) {
    await db.query(
      `INSERT INTO permissions (key, description)
       VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET description = EXCLUDED.description`,
      [perm.key, perm.description],
    );
  }

  for (const [roleName, def] of Object.entries(SYSTEM_ROLES) as Array<
    [RoleName, { description: string; permissions: readonly string[] }]
  >) {
    const roleRes = await db.query<{ id: string }>(
      `INSERT INTO roles (name, description, is_system)
       VALUES ($1, $2, TRUE)
       ON CONFLICT (name) DO UPDATE SET description = EXCLUDED.description
       RETURNING id`,
      [roleName, def.description],
    );
    const roleId = roleRes.rows[0]?.id;
    if (!roleId) continue;

    await db.query(
      `INSERT INTO role_permissions (role_id, permission_id)
       SELECT $1, p.id
       FROM permissions p
       WHERE p.key = ANY($2::varchar[])
       ON CONFLICT DO NOTHING`,
      [roleId, [...def.permissions]],
    );
  }
}

export async function seedSuperAdmin(
  db: DbExecutor,
  options: { email: string; password: string; fullName: string },
): Promise<void> {
  const email = options.email.trim().toLowerCase();
  const isMysql = db.dialect === "mysql";

  const existing = await db.query<{ id: string }>(
    isMysql
      ? "SELECT id FROM users WHERE LOWER(email) = ?"
      : "SELECT id FROM users WHERE LOWER(email) = $1",
    [email],
  );
  if (existing.rows.length > 0) {
    return;
  }

  const roleRes = await db.query<{ id: string }>(
    "SELECT id FROM roles WHERE name = 'super_admin'",
  );
  const roleId = roleRes.rows[0]?.id;
  if (!roleId) {
    throw new Error("super_admin role missing; run seedRbacDefaults first");
  }

  const passwordHash = await hashPassword(options.password);
  await db.query(
    isMysql
      ? `INSERT INTO users (id, email, password_hash, full_name, role_id, status)
         VALUES (?, ?, ?, ?, ?, 'active')`
      : `INSERT INTO users (email, password_hash, full_name, role_id, status)
         VALUES ($1, $2, $3, $4, 'active')`,
    isMysql
      ? [randomUUID(), email, passwordHash, options.fullName, roleId]
      : [email, passwordHash, options.fullName, roleId],
  );
}

export async function seedAll(
  db: DbManager,
  superAdmin: { email: string; password: string; fullName: string },
): Promise<void> {
  await db.withTransaction(async (tx) => {
    await seedRbacDefaults(tx);
    await seedSuperAdmin(tx, superAdmin);
    await seedTrustScoreDefaults(tx);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = getEnv();
  const logger = createLogger(env.LOG_LEVEL);
  const db = createDatabaseManager(env, logger);

  runMigrations(db)
    .then(() =>
      seedAll(db, {
        email: env.SEED_SUPERADMIN_EMAIL,
        password: env.SEED_SUPERADMIN_PASSWORD,
        fullName: env.SEED_SUPERADMIN_NAME,
      }),
    )
    .then(() => {
      logger.info("Database RBAC and initial Super Admin seeded", { dialect: db.dialect });
    })
    .catch((err: unknown) => {
      logger.error("Seed failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      process.exitCode = 1;
    })
    .finally(() => db.close());
}
