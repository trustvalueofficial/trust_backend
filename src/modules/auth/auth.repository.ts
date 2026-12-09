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

export async function findUserByEmailWithPermissions(
  db: DbExecutor,
  email: string,
): Promise<UserWithAuthRow | null> {
  const res = await db.query<UserWithAuthRow>(
    `SELECT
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
  return res.rows[0] ?? null;
}

export async function findUserByIdWithPermissions(
  db: DbExecutor,
  userId: string,
): Promise<UserWithAuthRow | null> {
  const res = await db.query<UserWithAuthRow>(
    `SELECT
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
  return res.rows[0] ?? null;
}

export async function updateLastLogin(db: DbExecutor, userId: string): Promise<void> {
  await db.query("UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1", [
    userId,
  ]);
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
  const res = await db.query<{ id: string }>(
    `INSERT INTO refresh_tokens (
       user_id, family_id, token_hash, expires_at, user_agent, ip_address
     ) VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [
      input.userId,
      input.familyId,
      input.tokenHash,
      input.expiresAt.toISOString(),
      input.userAgent ?? null,
      input.ipAddress ?? null,
    ],
  );
  const row = res.rows[0];
  if (!row) {
    throw new Error("Failed to insert refresh token");
  }
  return row;
}

export async function findRefreshTokenByHash(
  db: DbExecutor,
  tokenHash: string,
): Promise<RefreshTokenRow | null> {
  const res = await db.query<RefreshTokenRow>(
    `SELECT id, user_id, family_id, token_hash, expires_at, used_at, revoked_at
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
    `UPDATE refresh_tokens
     SET used_at = NOW(), replaced_by_id = $2
     WHERE id = $1`,
    [oldTokenId, newTokenId],
  );
}

export async function revokeRefreshTokenFamily(
  db: DbExecutor,
  familyId: string,
): Promise<void> {
  await db.query(
    `UPDATE refresh_tokens
     SET revoked_at = COALESCE(revoked_at, NOW())
     WHERE family_id = $1 AND revoked_at IS NULL`,
    [familyId],
  );
}

export async function revokeAllUserRefreshTokens(
  db: DbExecutor,
  userId: string,
): Promise<void> {
  await db.query(
    `UPDATE refresh_tokens
     SET revoked_at = COALESCE(revoked_at, NOW())
     WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId],
  );
}
