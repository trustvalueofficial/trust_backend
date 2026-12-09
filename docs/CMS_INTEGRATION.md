# CMS Integration Guide (`trustvalue_cms` -> `trustvalue-api`)

The Next.js CMS (`cms/`) must communicate exclusively with `trustvalue-api` over HTTPS and **never** connect directly to Cloud SQL.

## 1. Environment Variables for CMS (`cms/.env.local` / Cloud Run)

```env
# Server-side Backend API base URL (never expose internal URLs if private; BFF calls this)
TRUSTVALUE_API_URL=https://YOUR-CLOUD-RUN-API-URL
# Optional browser-facing base URL if client components call via Next.js proxy
NEXT_PUBLIC_APP_ENV=production
```

## 2. Recommended Authentication Flow (Next.js Server-Side BFF Pattern)

1. User submits login form to a Next.js Route Handler (`/api/auth/login` inside `cms/`).
2. The CMS server forwards `{ email, password }` to `POST ${TRUSTVALUE_API_URL}/api/v1/auth/login`.
3. `trustvalue-api` validates Argon2id password and returns:
   - `user` (`id`, `email`, `fullName`, `role`, `permissions`)
   - `accessToken` (15m JWT)
   - `refreshToken` (30d rotating opaque token)
   - `csrfToken`
4. The CMS stores `tv_access_token` and `tv_refresh_token` in `HttpOnly; Secure; SameSite=Lax` cookies (never `localStorage`) and forwards `Authorization: Bearer <accessToken>` from Next.js Server Components / Route Handlers.

## 3. Example Server-Side CMS API Client (Drop-in Reference)

```ts
// cms/lib/backend-client.ts
import { cookies } from "next/headers";

const API_BASE = process.env.TRUSTVALUE_API_URL || "http://127.0.0.1:8080";

export async function backendFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<{ success: boolean; data?: T; message?: string; code?: string }> {
  const cookieStore = await cookies();
  const accessToken = cookieStore.get("tv_access_token")?.value;

  const res = await fetch(`${API_BASE}/api/v1${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(init.headers || {}),
    },
    cache: "no-store",
  });

  return res.json();
}
```

## 4. Mapping Existing CMS Endpoints to Backend `/api/v1`

| Existing CMS Operation | Backend Endpoint | Required Permission |
| :--- | :--- | :--- |
| Login | `POST /api/v1/auth/login` | Public (rate-limited) |
| Refresh session | `POST /api/v1/auth/refresh` | Refresh token + CSRF |
| Current user & permissions | `GET /api/v1/auth/me` | Authenticated |
| List / Save Sector | `GET/POST /api/v1/cms/sectors` | `content:read` / `content:write` |
| Publish Sector | `POST /api/v1/cms/sectors/:slug/publish` | `content:publish` |
| List / Save Blog | `GET/POST /api/v1/cms/blogs` | `content:read` / `content:write` |
| Publish Blog | `POST /api/v1/cms/blogs/:slug/publish` | `content:publish` |
| List / Save Provider | `GET/POST /api/v1/cms/providers` | `content:read` / `content:write` |
| List / Save Offering | `GET/POST /api/v1/cms/offerings` | `content:read` / `content:write` |
| Manage Users & Roles | `GET/POST /api/v1/cms/users`, `GET /api/v1/cms/roles` | `users:read`, `users:write`, `roles:read` |
| Audit Ledger | `GET /api/v1/cms/audit-logs` | `audit:read` |
