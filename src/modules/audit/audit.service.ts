import type { Request } from "express";
import type { StructuredLogger } from "../../config/logger.js";
import type { DbExecutor } from "../../types/index.js";
import { insertAuditLog, type AuditLogInput } from "./audit.repository.js";

export function extractRequestContext(req: Request): Pick<
  AuditLogInput,
  "requestId" | "ipAddress" | "userAgent"
> {
  return {
    requestId: req.requestId,
    ipAddress: req.ip ?? null,
    userAgent: req.header("user-agent") ?? null,
  };
}

export async function recordAuditSafe(
  db: DbExecutor,
  logger: StructuredLogger,
  entry: AuditLogInput,
): Promise<void> {
  try {
    await insertAuditLog(db, entry);
  } catch (err) {
    logger.error("Failed to persist audit log entry", {
      action: entry.action,
      resourceType: entry.resourceType,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
