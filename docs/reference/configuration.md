# Configuration Reference

Environment variables read by MakeAnon. Copy `.env.example` (manual) or `.env.docker.example` (Docker Compose).

## Required

| Variable | Format | Description |
|----------|--------|-------------|
| `MASTER_ENCRYPTION_KEY` | 64 hex chars or 44 base64 chars (32 bytes) | Master key for AES-256-GCM encryption and HMAC-SHA256 hashing. Server exits if missing or invalid. |
| `DATABASE_URL` | PostgreSQL URI | Connection string for Prisma (`postgresql://user:pass@host:5432/db`). Generated automatically in Docker Compose from `DB_PASSWORD`. |
| `JWT_SECRET` | String (min 32 chars recommended) | HS256 JWT signing secret. Module throws on load if unset. |
| `EMAIL_DOMAINS` | Comma-separated hostnames | Seeded into the `domains` table on startup (first entry is default). |
| `DB_PASSWORD` | String | PostgreSQL password (required by `docker-compose.yml` and `scripts/rollout.sh`). |
| `PUBLIC_IP` | IPv4 address | Server public IP injected into Haraka config (required by `scripts/rollout.sh`). |

## HTTP server & docs

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | HTTP listen port |
| `HOST` | `0.0.0.0` | HTTP bind address |
| `NODE_ENV` | `development` | `production` hides 5xx messages and enables rotated log files |
| `BASE_URL` | `http://localhost:3000` | Base URL for verification and management links |
| `CORS_ORIGIN` | `BASE_URL` | Allowed CORS origin |
| `ENABLE_API_DOCS` | `true` | Set `false` to disable `/api/docs` and `/api/docs.json` |
| `LOG_LEVEL` | `info` (prod) / `debug` (dev) | Winston log verbosity |

## Inbound SMTP

| Variable | Default | Description |
|----------|---------|-------------|
| `SMTP_ENABLED` | `true` | Set `false` to disable inbound SMTP server |
| `SMTP_PORT` | `25` | Inbound SMTP port |
| `SMTP_HOST` | `0.0.0.0` | Inbound SMTP bind address |
| `SMTP_TLS_ENABLED` | `false` (`true` in Docker) | Enables STARTTLS warning check in production |
| `SMTP_TLS_KEY_PATH` | (unset; `/certs/smtp.key` in Docker) | Path to STARTTLS private key |
| `SMTP_TLS_CERT_PATH` | (unset; `/certs/smtp.crt` in Docker) | Path to STARTTLS certificate |
| `MAX_EMAIL_SIZE_BYTES` | `26214400` | Max single email size (25 MB) |
| `SMTP_MAX_CLIENTS` | `50` | Max concurrent inbound SMTP connections |
| `SMTP_MAX_IN_FLIGHT_BYTES` | `104857600` | Max combined raw bytes buffered across active `onData` handlers (100 MB); over-budget messages receive `452 4.3.1` |
| `MIN_PROCESSING_MS` | `100` | Minimum `processEmail` duration floor to reduce timing leaks |

## Outbound SMTP

| Variable | Default | Description |
|----------|---------|-------------|
| `SMTP_OUTBOUND_HOST` | `smtp.gmail.com` (`haraka` in Docker) | Outbound relay host |
| `SMTP_OUTBOUND_PORT` | `587` (`2525` in Docker) | Outbound relay port |
| `SMTP_OUTBOUND_SECURE` | `false` | Use implicit TLS (`true` for port 465) |
| `SMTP_OUTBOUND_USER` | (unset) | Optional SMTP auth username |
| `SMTP_OUTBOUND_PASS` | (unset) | Optional SMTP auth password |
| `SMTP_FROM_ADDRESS` | `SMTP_OUTBOUND_USER` | Sender envelope/header address for forwarded and system mail |
| `SMTP_FROM_NAME` | `MakeAnon` | Display name for outbound `From` header |

## Redis & rate limiting

| Variable | Default | Description |
|----------|---------|-------------|
| `REDIS_URL` | `redis://localhost:6379` | Redis connection URL |
| `REDIS_PREFIX` | `emask:` | Prefix applied to Redis keys |
| `RATE_LIMIT_WINDOW_MS` | `900000` | Global `/api/` rate-limit window (15 min) |
| `RATE_LIMIT_MAX_REQUESTS` | `100` | Global `/api/` max requests per window |
| `ALIAS_CREATION_LIMIT_PER_HOUR` | `10` | Per-destination-email alias creation limit |
| `ALIAS_CREATION_LIMIT_PER_IP_PER_HOUR` | `20` | Rate limit per IP for creating aliases (Redis + in-memory fallback) |
| `FORWARD_LIMIT_PER_MINUTE` | `30` | Per-alias outbound forwarding limit |

## Aliases, verification, and cleanup

| Variable | Default | Description |
|----------|---------|-------------|
| `MAX_ALIASES_PER_EMAIL` | `10` | Max active/unverified public aliases per destination email |
| `MAX_ALIASES_PER_USER` | `100` | Default max aliases per registered user |
| `ALIAS_LENGTH` | `8` | Random alias prefix length |
| `ALLOW_CUSTOM_ALIASES` | `true` | Set `false` to disallow user-chosen prefixes |
| `MIN_CUSTOM_ALIAS_LENGTH` | `4` | Minimum custom alias length (max `32`) |
| `REQUIRE_EMAIL_VERIFICATION` | `true` | Set `false` to activate new aliases immediately |
| `VERIFICATION_TOKEN_EXPIRY_HOURS` | `24` | Verification link validity |
| `VERIFICATION_RESEND_COOLDOWN` | `60` | Minimum seconds between resend tokens |
| `BLOCK_DISPOSABLE_EMAILS` | `false` | Reject known disposable destination domains |
| `LOG` | `ALL` | Scope for email logging in the database: `NONE`, `PRIVATE`, `PUBLIC`, `ALL` |
| `CLEANUP_INTERVAL_HOURS` | `1` | Interval between automated cleanup sweeps |
| `LOG_RETENTION_DAYS` | `30` | Delete `email_logs` older than N days (`0` disables) |
| `DELETE_EXPIRED_ALIASES` | `true` | Set `false` to retain aliases past `expiresAt` |
| `JWT_EXPIRES_IN` | `7d` | JWT expiration passed to `jsonwebtoken` |

## Docker / Caddy

| Variable | Default | Description |
|----------|---------|-------------|
| `DOMAIN` | `makeanon.info` | Primary HTTPS domain for Caddy and `certsync` |
| `ACME_EMAIL` | `admin@makeanon.info` | Email used for Let's Encrypt registration |
| `APP_IMAGE_TAG` | `latest` | Tag used for `makeanon-app` image |
| `HARAKA_IMAGE_TAG` | `latest` | Tag used for `makeanon-haraka` image |
