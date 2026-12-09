import type { QueryResult, QueryResultRow } from "pg";

export type RoleName =
  | "super_admin"
  | "admin"
  | "editor"
  | "content_manager"
  | "moderator";

export type UserStatus = "active" | "suspended" | "disabled";

export type DbDialect = "postgres" | "mysql";

export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  role: RoleName;
  permissions: string[];
  tokenId?: string;
}

export interface DbExecutor {
  readonly dialect: DbDialect;
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<T>>;
}

export interface DbManager extends DbExecutor {
  withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
  ping(timeoutMs?: number): Promise<{ ok: boolean; latencyMs: number }>;
  stats(): {
    totalCount: number;
    idleCount: number;
    waitingCount: number;
  };
  close(): Promise<void>;
}

export interface ApiSuccessResponse<T> {
  success: true;
  message: string;
  data: T;
  meta?: Record<string, unknown>;
}

export interface ApiErrorDetail {
  field?: string;
  message: string;
}

export interface ApiErrorResponse {
  success: false;
  message: string;
  code: string;
  requestId?: string;
  errors?: ApiErrorDetail[];
}
