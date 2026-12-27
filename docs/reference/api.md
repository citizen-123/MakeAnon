# API Reference

Base URL prefix: `/api/v1`. OpenAPI UI is served at `/api/docs` (JSON at `/api/docs.json`) unless `ENABLE_API_DOCS=false`.

![MakeAnon Swagger API Docs](../img/api-docs.png)

## Standard JSON envelopes

Success:

```json
{ "success": true, "data": {}, "message": "Optional message" }
```

Error:

```json
{ "success": false, "error": "Human-readable message" }
```

| Status | Meaning |
|--------|---------|
| `400` | Validation error, malformed JSON, invalid query filter, or bad input |
| `401` | Missing, expired, invalid, or revoked Bearer JWT |
| `403` | Authenticated user lacks admin privileges, or alias is unverified |
| `404` | Resource or route not found (paths are never reflected) |
| `409` | Unique constraint or serialization conflict |
| `413` | Request body exceeds `100kb` |
| `429` | Rate limit exceeded |
| `500` | Internal error (details hidden when `NODE_ENV=production`) |
| `503` | Database unhealthy (`/api/v1/health` only) |

## Health & stats

| Method | Path | Auth | Notes |
|--------|------|------|-------|
| `GET` | `/health` | None | Returns `{ success, status: "healthy" \| "degraded" \| "unhealthy", checks: { database, redis }, timestamp }` (`503` when DB down) |
| `GET` | `/stats` | None | Global counts cached 60 s in Redis |

## Public aliases & verification

| Method | Path | Auth | Rate Limit | Notes |
|--------|------|------|------------|-------|
| `POST` | `/alias` | None | 20/hr/IP (Redis + in-memory fallback) & 10/hr/email hash | Create public alias; returns `201` with `managementToken` |
| `GET` | `/verify/:token` | None | Global | Consumes token atomically; redirects to `BASE_URL` or returns JSON when unset |
| `POST` | `/verify/resend` | None | 20/15m/IP | Accepts `{ aliasId?, email? }`; returns generic `200` to prevent enumeration |
| `POST` | `/management-link` | None | 20/15m/IP | Accepts `{ aliasAddress, destinationEmail }`; returns generic `200` |
| `GET` | `/manage/:token` | None | 20/15m/IP | Alias details, recent logs, blocklist, and `scheduledDeletion` |
| `PUT` / `PATCH` | `/manage/:token` | None | 20/15m/IP | Update `label`, `description`, `isActive` (`replyEnabled: true` rejected with `400`) |
| `DELETE` | `/manage/:token` | None | 20/15m/IP | Delete alias and decrement `Domain.aliasCount` |
| `POST` | `/manage/:token/block` | None | 20/15m/IP | Upsert exact or glob (`isPattern: true`, max 5 `*`) sender block |
| `DELETE` | `/manage/:token/block/:senderId` | None | 20/15m/IP | Remove blocked sender |

## Authentication

| Method | Path | Auth | Rate Limit | Notes |
|--------|------|------|------------|-------|
| `POST` | `/auth/signup` | None | 5/hr/IP | Creates non-admin user; returns `201` + JWT (`409` on duplicate email) |
| `POST` | `/auth/login` | None | 10/15m/IP & 5 failed/15m/email hash | Constant-work bcrypt comparison; returns JWT |
| `GET` | `/auth/profile` | JWT | Global | Returns decrypted email and alias count |
| `PUT` | `/auth/profile` | JWT | Global | Updates optional `name` (max 100 chars) |
| `POST` | `/auth/change-password` | JWT | Global | Checks `currentPassword` and increments `tokenVersion` before returning a fresh JWT |
| `DELETE` | `/auth/account` | JWT | Global | Requires `password` (or `confirmEmail` for legacy passwordless users) |

## Private aliases (JWT required)

| Method | Path | Notes |
|--------|------|-------|
| `POST` | `/aliases` | Create private alias; skips verification only when destination equals user's verified email |
| `GET` | `/aliases` | Query: `page`, `limit` (1 to 100), `sortBy`, `sortOrder` (`asc`/`desc`), `active` (`true`/`false`, else `400`) |
| `GET` | `/aliases/stats` | User totals, `maxAliases`, and 5 most recent active aliases |
| `GET` | `/aliases/logs` | Paginated logs; optional string filters `aliasId`, `status` |
| `GET` | `/aliases/:id` | Single alias with last 20 logs and blocklist |
| `PUT` / `PATCH` | `/aliases/:id` | Update `label`, `description`, `isActive`, `expiresAt` (ISO date within 365 days or `null`) |
| `DELETE` | `/aliases/:id` | Delete alias, decrement `Domain.aliasCount`, invalidate cache |
| `POST` | `/aliases/:id/toggle` | Toggle `isActive` (requires `emailVerified: true` to activate) |

## Domains

| Method | Path | Auth | Notes |
|--------|------|------|-------|
| `GET` | `/domains` | None | Lists active public domains (`{ id, domain, description, isDefault, aliasCount }`) |
| `GET` | `/domains/:id` | None | Active public domain only (`404` otherwise) |
| `POST` | `/domains` | JWT + Admin | Create domain |
| `PUT` / `PATCH` | `/domains/:id` | JWT + Admin | Update `description`, `isDefault`, `isPublic` |
| `DELETE` | `/domains/:id` | JWT + Admin | Refuses delete when aliases exist (`400`) |
| `POST` | `/domains/:id/toggle` | JWT + Admin | Toggle `isActive` |

## Admin (JWT + Admin required)

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/admin/stats` | Totals, UTC daily/weekly counts, top 5 domains |
| `GET` | `/admin/users` | Paginated; `search` matches exact email HMAC (if contains `@`) or `name` substring |
| `PUT` | `/admin/users/:id` | Update `isActive`, `isAdmin` (self-demotion blocked), `maxAliases` (0 to 100000) |
| `GET` | `/admin/aliases` | Paginated; `search` matches `alias`/`fullAddress` substring or exact email HMAC; `active` (`true`/`false`, else `400`) |
| `DELETE` | `/admin/aliases/:id` | Delete alias and invalidate cache |
| `GET` | `/admin/logs` | Paginated; filters `status`, `search` (`toAlias` substring) |
| `POST` | `/admin/cleanup` | Runs `runCleanup()` immediately and returns summary counts |

## Field redaction guarantee

API responses never return `password`, `destinationIv`, `destinationSalt`, `destinationAuthTag`, `destinationHash`, `isEncrypted`, `emailIv`, `emailSalt`, `emailAuthTag`, or `emailHash`. Admin alias endpoints also omit `managementToken` and `replyPrefix`.
