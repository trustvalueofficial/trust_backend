import { parseJsonColumn } from "../../database/dialect.js";
import type { DbExecutor, RoleName } from "../../types/index.js";

export interface AuditLogInput {
  actorUserId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  status?: "success" | "failure" | "denied";
  requestId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, unknown>;
}

export interface AuditLogRecord {
  id: string;
  actor_user_id: string | null;
  actor_email?: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  status: "success" | "failure" | "denied";
  request_id: string | null;
  ip_address: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface AuditLogQuery {
  page: number;
  limit: number;
  action?: string;
  resourceType?: string;
  status?: "success" | "failure" | "denied";
  actorUserId?: string;
}

export async function insertAuditLog(db: DbExecutor, entry: AuditLogInput): Promise<void> {
  const isMysql = db.dialect === "mysql";
  await db.query(
    isMysql
      ? `INSERT INTO audit_logs (
          actor_user_id, action, resource_type, resource_id, status,
          request_id, ip_address, user_agent, metadata
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      : `INSERT INTO audit_logs (
          actor_user_id, action, resource_type, resource_id, status,
          request_id, ip_address, user_agent, metadata
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
    [
      entry.actorUserId ?? null,
      entry.action,
      entry.resourceType,
      entry.resourceId ?? null,
      entry.status ?? "success",
      entry.requestId ?? null,
      entry.ipAddress ?? null,
      entry.userAgent ?? null,
      JSON.stringify(entry.metadata ?? {}),
    ],
  );
}

export async function queryAuditLogs(
  db: DbExecutor,
  filters: AuditLogQuery,
): Promise<{ items: AuditLogRecord[]; total: number }> {
  const isMysql = db.dialect === "mysql";
  const ph = (idx: number) => (isMysql ? "?" : `$${idx}`);

  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters.action) {
    params.push(filters.action);
    conditions.push(`a.action = ${ph(params.length)}`);
  }
  if (filters.resourceType) {
    params.push(filters.resourceType);
    conditions.push(`a.resource_type = ${ph(params.length)}`);
  }
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`a.status = ${ph(params.length)}`);
  }
  if (filters.actorUserId) {
    params.push(filters.actorUserId);
    conditions.push(`a.actor_user_id = ${ph(params.length)}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const countRes = await db.query<{ count: string | number }>(
    isMysql
      ? `SELECT COUNT(*) AS count FROM audit_logs a ${whereClause}`
      : `SELECT COUNT(*)::text AS count FROM audit_logs a ${whereClause}`,
    params,
  );
  const total = Number(countRes.rows[0]?.count ?? 0);

  const offset = (filters.page - 1) * filters.limit;
  params.push(filters.limit, offset);

  const dataRes = await db.query<AuditLogRecord & { role_name?: RoleName }>(
    `SELECT
       ${isMysql ? "CAST(a.id AS CHAR)" : "a.id::text"} AS id,
       a.actor_user_id,
       u.email AS actor_email,
       a.action,
       a.resource_type,
       a.resource_id,
       a.status,
       a.request_id,
       a.ip_address,
       a.metadata,
       a.created_at
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_user_id
     ${whereClause}
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT ${ph(params.length - 1)} OFFSET ${ph(params.length)}`,
    params,
  );

  return {
    items: dataRes.rows.map((r) => ({ ...r, metadata: parseJsonColumn(r.metadata) })),
    total,
  };
}
