# TrustValue Production Backend (`trustvalue-api`)

Central, stateless REST API and business logic layer for **TrustValue**, built with **Node.js**, **Express**, **TypeScript**, and **PostgreSQL 18**.

---

## Architecture Overview

- **Modular Monolith** under `src/modules/` (`auth`, `users`, `roles`, `audit`, `content`, `public`, `health`, `trust-score`) with strict `routes -> controller -> service -> repository` boundaries.
- **Database**: PostgreSQL 18 (`pg` connection pool + transaction helper + versioned SQL migrations in `src/database/migrations/`). Supports both TCP (`DATABASE_URL`) and Cloud SQL Unix sockets (`CLOUD_SQL_CONNECTION_NAME`).
- **Security**:
  - `Argon2id` (`@node-rs/argon2`) password hashing + timing-safe dummy verify on unknown emails.
  - Short-lived JWT access tokens + opaque refresh token rotation with **reuse detection** (revokes entire token family on replay).
  - `HttpOnly`, `Secure`, `SameSite` session cookies + double-submit `X-CSRF-Token` enforcement for cookie-based mutations.
  - Server-side RBAC (`super_admin`, `admin`, `content_manager`, `editor`, `moderator`) + granular permissions (`content:publish`, `users:write`, `audit:read`, etc.).
  - Transactional immutable `audit_logs` on authentication, authorization denials, user governance, and CMS mutations.
  - `helmet`, strict CORS allowlist, body-size caps, Zod validation, and rate limiting.
- **Resilience & Observability**:
  - Structured JSON logging (Cloud Logging compatible) with automatic secret/token redaction and `X-Request-Id` correlation.
  - `/health/live` (zero DB load) and `/health/ready` (cached DB ping + pool stats).
  - Overload shedding (`503 Retry-After`) on DB pool queue saturation + graceful `SIGTERM` draining.

---

## Quick Start (Local Development)

### 1. Prerequisites
- Node.js `>= 20` (LTS `22` recommended; verified on `v24.21.0`)
- PostgreSQL 18 (local instance, Docker `postgres:18-alpine`, or Cloud SQL Auth Proxy)

### 2. Install & Configure
```bash
npm install
cp .env.example .env
```

Update `DATABASE_URL` and `JWT_ACCESS_SECRET` in `.env`.

### 3. Run Migrations & Seed Initial RBAC + Super Admin
```bash
npm run migrate
npm run seed
# Optional: seed SafeGuard Life demo trust entity & snapshot
npm run seed:trust-demo
```

### 4. Start Development Server
```bash
npm run dev
```

### 5. Run Tests & Typecheck
```bash
npm run typecheck
npm test
```

> Note: When `TEST_DATABASE_URL` is not set, `npm test` executes migrations and SQL queries against an in-process PostgreSQL engine (`@electric-sql/pglite`). Set `TEST_DATABASE_URL=postgresql://...` to run the exact same suite against a live PostgreSQL 18 server.

---

## Environment Variables

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | No | `development` | `development` \| `test` \| `production` |
| `PORT` | No | `8080` | HTTP listen port |
| `LOG_LEVEL` | No | `info` | `debug` \| `info` \| `warn` \| `error` |
| `DATABASE_URL` | Conditional | — | PostgreSQL connection URI (if not using Cloud SQL socket or `DB_HOST`) |
| `CLOUD_SQL_CONNECTION_NAME` | Conditional | — | e.g. `cs-project-4qyh9r0o:us-east1:trustscore123` |
| `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Conditional | `trustvalue`, `postgres` | Database credentials (use Secret Manager in GCP) |
| `DB_POOL_MAX` | No | `10` | Max connections per Cloud Run instance |
| `DB_STATEMENT_TIMEOUT_MS` | No | `10000` | Per-query timeout in milliseconds |
| `JWT_ACCESS_SECRET` | **Yes** | — | Signing secret (`>= 32` chars) |
| `JWT_ACCESS_TTL_SECONDS` | No | `900` | Access token lifetime (15 min) |
| `REFRESH_TOKEN_TTL_DAYS` | No | `30` | Refresh token lifetime |
| `CORS_ALLOWED_ORIGINS` | No | `http://localhost:3001,http://localhost:3000` | Comma-separated allowed origins |
| `COOKIE_SECURE` | No | `true` in prod | `Secure` cookie flag |
| `COOKIE_SAME_SITE` | No | `lax` | `lax` \| `strict` \| `none` |
| `RATE_LIMIT_MAX_REQUESTS` | No | `120` | General `/api/v1` requests per window |
| `AUTH_RATE_LIMIT_MAX_REQUESTS` | No | `10` | Auth login/refresh requests per window |
| `GOOGLE_MAPS_API_KEY` | No | — | Optional Google Places API (New) key (`google_places` skips gracefully when unset) |
| `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`, `REDDIT_USER_AGENT` | No | Public RSS fallback | Optional Reddit OAuth2 app credentials |
| `ANTHROPIC_API_KEY`, `EXTRACT_MODEL` | No | Deterministic fallback | Optional LLM claim extractor configuration |

---

## Documentation Index

- [`docs/openapi.json`](docs/openapi.json) — OpenAPI 3.1 contract (`GET /api/v1/openapi.json` in dev)
- [`docs/ARCHITECTURE_AND_SCALING.md`](docs/ARCHITECTURE_AND_SCALING.md) — Architecture, V8/Cloud Run scaling, and 1M RPM roadmap
- [`docs/CMS_INTEGRATION.md`](docs/CMS_INTEGRATION.md) — Connecting `cms/` safely over HTTPS
- [`docs/GCP_DEPLOYMENT_GUIDE.md`](docs/GCP_DEPLOYMENT_GUIDE.md) — Complete Cloud Run + Secret Manager + Cloud SQL Private IP guide
- [`load-tests/`](load-tests/) — k6 baseline and progressive load scripts
