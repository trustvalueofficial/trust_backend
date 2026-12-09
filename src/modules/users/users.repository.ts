import type { DbExecutor, RoleName, UserStatus } from "../../types/index.js";

export interface PublicUserRow {
  id: string;
  email: string;
  full_name: string;
  status: UserStatus;
  role: RoleName;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export async function listUsers(
  db: DbExecutor,
  filters: { page: number; limit: number; role?: RoleName; status?: UserStatus },
): Promise<{ items: PublicUserRow[]; total: number }> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters.role) {
    params.push(filters.role);
    conditions.push(`r.name = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`u.status = $${params.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const countRes = await db.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     ${whereClause}`,
    params,
  );
  const total = Number(countRes.rows[0]?.count ?? 0);

  const offset = (filters.page - 1) * filters.limit;
  params.push(filters.limit, offset);

  const dataRes = await db.query<PublicUserRow>(
    `SELECT
       u.id,
       u.email,
       u.full_name,
       u.status,
       r.name AS role,
       u.last_login_at,
       u.created_at,
       u.updated_at
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     ${whereClause}
     ORDER BY u.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );

  return { items: dataRes.rows, total };
}

export async function findRoleIdByName(db: DbExecutor, role: RoleName): Promise<string | null> {
  const res = await db.query<{ id: string }>("SELECT id FROM roles WHERE name = $1", [role]);
  return res.rows[0]?.id ?? null;
}

export async function findUserSummaryById(
  db: DbExecutor,
  userId: string,
): Promise<PublicUserRow | null> {
  const res = await db.query<PublicUserRow>(
    `SELECT
       u.id,
       u.email,
       u.full_name,
       u.status,
       r.name AS role,
       u.last_login_at,
       u.created_at,
       u.updated_at
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     WHERE u.id = $1`,
    [userId],
  );
  return res.rows[0] ?? null;
}

export async function countActiveSuperAdmins(db: DbExecutor): Promise<number> {
  const res = await db.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     WHERE r.name = 'super_admin' AND u.status = 'active'`,
  );
  return Number(res.rows[0]?.count ?? 0);
}

export async function insertUser(
  db: DbExecutor,
  input: { email: string; passwordHash: string; fullName: string; roleId: string },
): Promise<PublicUserRow> {
  const res = await db.query<{ id: string }>(
    `INSERT INTO users (email, password_hash, full_name, role_id, status)
     VALUES (LOWER($1), $2, $3, $4, 'active')
     RETURNING id`,
    [input.email.trim(), input.passwordHash, input.fullName.trim(), input.roleId],
  );
  const createdId = res.rows[0]?.id;
  if (!createdId) {
    throw new Error("Failed to insert user");
  }
  const summary = await findUserSummaryById(db, createdId);
  if (!summary) {
    throw new Error("Created user not found");
  }
  return summary;
}
