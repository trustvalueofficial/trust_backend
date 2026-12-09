import { randomUUID } from "node:crypto";
import { formatDbDate, normalizePermissions } from "../../database/dialect.js";
import type { DbExecutor, RoleName, UserStatus } from "../../types/index.js";

export interface UserWithAuthRow {
  id: string;
  email: string;
  password_hash: string;
  full_name: string;
  status: UserStatus;
  role_name: RoleName;
  permissions: string[];
  last_login_at: string | null;
}

export interface RefreshTokenRow {
  id: string;
  user_id: string;
  family_id: string;
  token_hash: string;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
}

function normalizeAuthRow(row: UserWithAuthRow | undefined): UserWithAuthRow | null {
  if (!row) return null;
  return {
    ...row,
    permissions: normalizePermissions(row.permissions),
  };
}

export async function findUserByEmailWithPermissions(
  db: DbExecutor,
  email: string,
): Promise<UserWithAuthRow | null> {
  const isMysql = db.dialect === "mysql";
  const res = await db.query<UserWithAuthRow>(
    isMysql
      ? `SELECT
           u.id,
           u.email,
           u.password_hash,
           u.full_name,
           u.status,
           u.last_login_at,
           r.name AS role_name,
           COALESCE(GROUP_CONCAT(p.\`key\`), '') AS permissions
         FROM users u
         INNER JOIN roles r ON r.id = u.role_id
         LEFT JOIN role_permissions rp ON rp.role_id = r.id
         LEFT JOIN permissions p ON p.id = rp.permission_id
         WHERE LOWER(u.email) = LOWER(?)
         GROUP BY u.id, r.name`
      : `SELECT
           u.id,
           u.email,
           u.password_hash,
           u.full_name,
           u.status,
           u.last_login_at,
           r.name AS role_name,
           COALESCE(
             ARRAY_AGG(p.key) FILTER (WHERE p.key IS NOT NULL),
             ARRAY[]::varchar[]
           ) AS permissions
         FROM users u
         INNER JOIN roles r ON r.id = u.role_id
         LEFT JOIN role_permissions rp ON rp.role_id = r.id
         LEFT JOIN permissions p ON p.id = rp.permission_id
         WHERE LOWER(u.email) = LOWER($1)
         GROUP BY u.id, r.name`,
    [email.trim()],
  );
  return normalizeAuthRow(res.rows[0]);
}

export async function findUserByIdWithPermissions(
  db: DbExecutor,
  userId: string,
): Promise<UserWithAuthRow | null> {
  const isMysql = db.dialect === "mysql";
  const res = await db.query<UserWithAuthRow>(
    isMysql
      ? `SELECT
           u.id,
           u.email,
           u.password_hash,
           u.full_name,
           u.status,
           u.last_login_at,
           r.name AS role_name,
           COALESCE(GROUP_CONCAT(p.\`key\`), '') AS permissions
         FROM users u
         INNER JOIN roles r ON r.id = u.role_id
         LEFT JOIN role_permissions rp ON rp.role_id = r.id
         LEFT JOIN permissions p ON p.id = rp.permission_id
         WHERE u.id = ?
         GROUP BY u.id, r.name`
      : `SELECT
           u.id,
           u.email,
           u.password_hash,
           u.full_name,
           u.status,
           u.last_login_at,
           r.name AS role_name,
           COALESCE(
             ARRAY_AGG(p.key) FILTER (WHERE p.key IS NOT NULL),
             ARRAY[]::varchar[]
           ) AS permissions
         FROM users u
         INNER JOIN roles r ON r.id = u.role_id
         LEFT JOIN role_permissions rp ON rp.role_id = r.id
         LEFT JOIN permissions p ON p.id = rp.permission_id
         WHERE u.id = $1
         GROUP BY u.id, r.name`,
    [userId],
  );
  return normalizeAuthRow(res.rows[0]);
}

export async function updateLastLogin(db: DbExecutor, userId: string): Promise<void> {
  await db.query(
    db.dialect === "mysql"
      ? "UPDATE users SET last_login_at = NOW(6), updated_at = NOW(6) WHERE id = ?"
      : "UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1",
    [userId],
  );
}

export async function insertRefreshToken(
  db: DbExecutor,
  input: {
    userId: string;
    familyId: string;
    tokenHash: string;
    expiresAt: Date;
    userAgent?: string | null;
    ipAddress?: string | null;
  },
): Promise<{ id: string }> {
  const id = randomUUID();
  const expiresFormatted = formatDbDate(db.dialect, input.expiresAt);
  await db.query(
    db.dialect === "mysql"
      ? `INSERT INTO refresh_tokens (
           id, user_id, family_id, token_hash, expires_at, user_agent, ip_address
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      : `INSERT INTO refresh_tokens (
           id, user_id, family_id, token_hash, expires_at, user_agent, ip_address
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      id,
      input.userId,
      input.familyId,
      input.tokenHash,
      expiresFormatted,
      input.userAgent ?? null,
      input.ipAddress ?? null,
    ],
  );
  return { id };
}

export async function findRefreshTokenByHash(
  db: DbExecutor,
  tokenHash: string,
): Promise<RefreshTokenRow | null> {
  const res = await db.query<RefreshTokenRow>(
    db.dialect === "mysql"
      ? `SELECT id, user_id, family_id, token_hash, expires_at, used_at, revoked_at
         FROM refresh_tokens
         WHERE token_hash = ?`
      : `SELECT id, user_id, family_id, token_hash, expires_at, used_at, revoked_at
         FROM refresh_tokens
         WHERE token_hash = $1`,
    [tokenHash],
  );
  return res.rows[0] ?? null;
}

export async function markRefreshTokenRotated(
  db: DbExecutor,
  oldTokenId: string,
  newTokenId: string,
): Promise<void> {
  await db.query(
    db.dialect === "mysql"
      ? `UPDATE refresh_tokens SET used_at = NOW(6), replaced_by_id = ? WHERE id = ?`
      : `UPDATE refresh_tokens SET used_at = NOW(), replaced_by_id = $2 WHERE id = $1`,
    db.dialect === "mysql" ? [newTokenId, oldTokenId] : [oldTokenId, newTokenId],
  );
}

export async function revokeRefreshTokenFamily(
  db: DbExecutor,
  familyId: string,
): Promise<void> {
  await db.query(
    db.dialect === "mysql"
      ? `UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, NOW(6)) WHERE family_id = ? AND revoked_at IS NULL`
      : `UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, NOW()) WHERE family_id = $1 AND revoked_at IS NULL`,
    [familyId],
  );
}

export async function revokeAllUserRefreshTokens(
  db: DbExecutor,
  userId: string,
): Promise<void> {
  await db.query(
    db.dialect === "mysql"
      ? `UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, NOW(6)) WHERE user_id = ? AND revoked_at IS NULL`
      : `UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, NOW()) WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId],
  );
}
