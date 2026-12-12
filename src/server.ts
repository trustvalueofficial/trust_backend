import http from "node:http";
import { createApp } from "./app.js";
import { getEnv, type AppEnv } from "./config/env.js";
import { createLogger } from "./config/logger.js";
import { createDatabaseManager } from "./database/pool.js";

let env: AppEnv;
try {
  env = getEnv();
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(
    `${JSON.stringify({
      severity: "CRITICAL",
      timestamp: new Date().toISOString(),
      message: "Startup aborted: invalid or missing environment configuration",
      details: message,
    })}\n`,
  );
  process.exit(1);
}

const logger = createLogger(env.LOG_LEVEL);
const db = createDatabaseManager(env, logger);

let isShuttingDown = false;

const app = createApp({
  env,
  db,
  logger,
  getIsShuttingDown: () => isShuttingDown,
});

const server = http.createServer(app);
// Keep-alive slightly above standard load balancer (Cloud Run / GFE) idle timeout
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.requestTimeout = env.REQUEST_TIMEOUT_MS;

server.listen(env.PORT, "0.0.0.0", () => {
  logger.info("TrustValue API server listening", {
    port: env.PORT,
    nodeEnv: env.NODE_ENV,
    nodeVersion: process.version,
  });
});

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.info("Graceful shutdown initiated", { signal });

  const forceExitTimer = setTimeout(() => {
    logger.error("Forced shutdown after drain timeout");
    process.exit(1);
  }, 10000);
  forceExitTimer.unref();

  await new Promise<void>((resolve) => {
    server.close((err) => {
      if (err) {
        logger.error("HTTP server close error", { error: err.message });
      }
      resolve();
    });
  });

  await db.close();
  logger.info("Shutdown complete");
  process.exit(0);
}

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

process.on("unhandledRejection", (reason) => {
  logger.error("Unhandled promise rejection", {
    error: reason instanceof Error ? reason : String(reason),
  });
});

process.on("uncaughtException", (err) => {
  logger.error("Uncaught exception", { error: err });
  void shutdown("uncaughtException");
});
