# TrustValue Backend — Architecture & Scaling Engineering Guide

## 1. System Architecture Diagram

```text
                    +------------------------------------------+
                    |   Google Cloud Load Balancer / Cloud CDN |
                    +--------------------+---------------------+
                                         |
            +----------------------------+----------------------------+
            | Public Traffic (trustvalue.ai)                          | CMS Traffic (cms.trustvalue.ai)
            v                                                         v
+------------------------+                                +------------------------+
|  Frontend (Next.js)    |                                |     CMS (Next.js)      |
|  Public Read Consumer  |                                |  Server-Side BFF / UI  |
+-----------+------------+                                +-----------+------------+
            | HTTPS (GET /api/v1/public/*)                            | HTTPS (Auth + /api/v1/cms/*)
            +----------------------------+----------------------------+
                                         |
                                         v
                    +------------------------------------------+
                    |    Cloud Run: trustvalue-api (Stateless) |
                    |  - Express + TypeScript (Node.js LTS)    |
                    |  - Helmet, CORS, Rate Limit, CSRF        |
                    |  - Zod Validation, Argon2id, JWT + RBAC  |
                    |  - Overload Shedding + Graceful Shutdown |
                    +--------------------+---------------------+
                                         |
                                         | Private IP (VPC / Cloud SQL Proxy)
                                         v
                    +------------------------------------------+
                    |  Google Cloud SQL: PostgreSQL 18.7       |
                    |  cs-project-4qyh9r0o:us-east1:trustscore123
                    |  - 4 vCPU / 16 GB RAM / Private IP       |
                    +------------------------------------------+
```

---

## 2. Node.js, V8, Worker Threads & Cloud Run

- **V8 & Event Loop**: V8 compiles JavaScript to machine code and manages heap garbage collection; Node.js libuv multiplexes non-blocking I/O (HTTP sockets, PostgreSQL network I/O) on a single event loop thread. Never block the event loop with synchronous crypto, large JSON regex backtracking, or CPU loops.
- **Argon2id & Worker Threads**: `@node-rs/argon2` executes password hashing in libuv's native thread pool (off the JS event loop), so login hashing does not stall concurrent HTTP requests. Reserve Node `worker_threads` strictly for future CPU-bound tasks (e.g., batch trust-score recalculation if run in-process).
- **Why no Node.js `cluster`**: Cloud Run already schedules and isolates independent container instances across vCPUs (`--concurrency=80`, `--cpu=1..2`). Running `cluster` inside a 1-vCPU container wastes memory and complicates graceful `SIGTERM` draining.

---

## 3. Database Connection Math (Cloud SQL PostgreSQL 18.7)

Your verified Cloud SQL instance (`trustscore123`, `4 vCPU, 16 GB RAM`) supports a finite `max_connections` budget (typically ~400–500 default on 16 GB, optimal active concurrency ~50–100 before context-switching degrades throughput).

- **Per-instance pool sizing**: `DB_POOL_MAX=10` (default).
- **Capacity math**: At `max-instances=20`, worst-case total connections = `20 * 10 = 200`, safely below Cloud SQL exhaustion.
- **Overload protection**: `overloadProtection` returns `503 Service Unavailable` (`Retry-After: 5`) if `waitingCount >= poolMax * 3`, preventing cascading latency timeouts.
- **Statement timeout**: `DB_STATEMENT_TIMEOUT_MS=10000` aborts runaway queries at PostgreSQL level.

---

## 4. Progressive Path to 1,000,000 Requests/Min (~16,667 RPS)

Treat 16,667 RPS as a staged capacity target, **not** something a single un-cached PostgreSQL instance serves directly:

1. **Stage 1 (Launch — 0 to 500 RPS)**:
   - Cloud Run (`min-instances=1`, `max-instances=20`, `concurrency=80`) + Cloud SQL `trustscore123` (`DB_POOL_MAX=10`).
   - Public endpoints return `Cache-Control: public, max-age=60, s-maxage=300, stale-while-revalidate=600` so Cloud CDN / Next.js ISR absorbs >90% of public read traffic.
2. **Stage 2 (500 to 3,000 RPS)**:
   - Place **Cloud CDN** in front of `/api/v1/public/*` (eliminates origin hits for published sectors/blogs/providers).
   - Introduce **Google Cloud Memorystore (Redis)** for:
     - Distributed rate limiting (replacing per-instance in-memory store).
     - Hot read-through entity cache (`tv:public:{type}:{slug}`).
   - Add **PgBouncer** connection pooling if Cloud Run `max-instances` exceeds 40.
3. **Stage 3 (3,000 to 16,667+ RPS)**:
   - Add **Cloud SQL Read Replicas** in `us-east1` (or multi-region read replicas close to `europe-west1` services) to separate read queries from writes.
   - Offload heavy ingestion/review scoring to **Cloud Pub/Sub + asynchronous worker service** (return `202 Accepted` on ingestion).
   - Validate each stage using `load-tests/k6-progressive.js` before raising autoscaling ceilings.
