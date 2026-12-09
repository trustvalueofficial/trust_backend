type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const CLOUD_SEVERITY: Record<LogLevel, string> = {
  debug: "DEBUG",
  info: "INFO",
  warn: "WARNING",
  error: "ERROR",
};

const SENSITIVE_KEY_PATTERN =
  /^(password|passwordhash|token|accesstoken|refreshtoken|secret|authorization|cookie|set-cookie|apikey|api_key|privatekey)$/i;

export function redactSensitive(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || value === undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitive(item, depth + 1));
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      ...(process.env.NODE_ENV !== "production" && value.stack
        ? { stack: value.stack }
        : {}),
    };
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = redactSensitive(val, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export class StructuredLogger {
  private readonly minPriority: number;

  constructor(level: LogLevel = "info") {
    this.minPriority = LEVEL_PRIORITY[level];
  }

  private emit(level: LogLevel, message: string, context?: Record<string, unknown>): void {
    if (LEVEL_PRIORITY[level] < this.minPriority) {
      return;
    }
    const payload = {
      severity: CLOUD_SEVERITY[level],
      timestamp: new Date().toISOString(),
      message,
      ...(context ? (redactSensitive(context) as Record<string, unknown>) : {}),
    };
    const line = JSON.stringify(payload);
    if (level === "error" || level === "warn") {
      process.stderr.write(`${line}\n`);
    } else {
      process.stdout.write(`${line}\n`);
    }
  }

  debug(message: string, context?: Record<string, unknown>): void {
    this.emit("debug", message, context);
  }

  info(message: string, context?: Record<string, unknown>): void {
    this.emit("info", message, context);
  }

  warn(message: string, context?: Record<string, unknown>): void {
    this.emit("warn", message, context);
  }

  error(message: string, context?: Record<string, unknown>): void {
    this.emit("error", message, context);
  }
}

export function createLogger(level?: LogLevel): StructuredLogger {
  const configured =
    level ?? ((process.env.LOG_LEVEL as LogLevel | undefined) || "info");
  return new StructuredLogger(configured in LEVEL_PRIORITY ? configured : "info");
}
