import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import type { StructuredLogger } from "../config/logger.js";
import type { ApiErrorDetail, ApiErrorResponse } from "../types/index.js";
import { AppError } from "../utils/AppError.js";

interface PgLikeError {
  code?: string;
  detail?: string;
  constraint?: string;
}

function mapDatabaseError(err: PgLikeError): AppError | null {
  switch (err.code) {
    case "23505":
    case "ER_DUP_ENTRY":
      return AppError.conflict("A record with this unique value already exists", "UNIQUE_CONFLICT");
    case "23503":
    case "ER_NO_REFERENCED_ROW":
    case "ER_NO_REFERENCED_ROW_2":
      return AppError.badRequest("Referenced record does not exist", "FOREIGN_KEY_VIOLATION");
    case "23502":
    case "ER_BAD_NULL_ERROR":
      return AppError.badRequest("Missing required field", "NOT_NULL_VIOLATION");
    case "57014":
      return AppError.serviceUnavailable("Database query timed out", "QUERY_TIMEOUT");
    case "53300":
    case "ER_CON_COUNT_ERROR":
      return AppError.serviceUnavailable("Database connection limit reached", "DB_OVERLOADED");
    default:
      return null;
  }
}

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(AppError.notFound(`Route not found: ${req.method} ${req.originalUrl}`, "ROUTE_NOT_FOUND"));
}

export function createErrorHandler(logger: StructuredLogger, isProduction: boolean) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    let appError: AppError;

    if (err instanceof AppError) {
      appError = err;
    } else if (err instanceof ZodError) {
      const details: ApiErrorDetail[] = err.issues.map((issue) => ({
        field: issue.path.join(".") || undefined,
        message: issue.message,
      }));
      appError = AppError.badRequest("Validation failed", "VALIDATION_ERROR", details);
    } else if (
      err instanceof SyntaxError &&
      typeof (err as { status?: number }).status === "number" &&
      (err as { status?: number }).status === 400
    ) {
      appError = AppError.badRequest("Malformed JSON payload", "INVALID_JSON");
    } else {
      const mappedDb = mapDatabaseError((err ?? {}) as PgLikeError);
      if (mappedDb) {
        appError = mappedDb;
      } else {
        appError = new AppError("Internal server error", 500, "INTERNAL_ERROR", undefined, false);
      }
    }

    if (appError.statusCode >= 500) {
      logger.error("Unhandled request error", {
        requestId: req.requestId,
        code: appError.code,
        statusCode: appError.statusCode,
        path: req.originalUrl,
        method: req.method,
        error: err instanceof Error ? err : String(err),
      });
    }

    const body: ApiErrorResponse = {
      success: false,
      message:
        isProduction && !appError.isOperational ? "Internal server error" : appError.message,
      code: appError.code,
      requestId: req.requestId,
      ...(appError.errors && appError.errors.length > 0 ? { errors: appError.errors } : {}),
    };

    res.status(appError.statusCode).json(body);
  };
}
