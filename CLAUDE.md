# MakeAnon - Email Masking & Forwarding Service

## Project Overview

Privacy-focused email masking service that creates aliases to protect real email addresses. Users can create aliases anonymously (managed via tokens) or with registered accounts. Emails sent to aliases are forwarded to the real destination after decryption.

Live at **https://makeanon.info**

## Tech Stack

- **Runtime**: Node.js >= 20, TypeScript 5.x, Express 5.x
- **Database**: PostgreSQL 17 via Prisma 7 (with `@prisma/adapter-pg`)
- **Cache**: Redis 7 via ioredis
- **Inbound SMTP**: `smtp-server` on port 25
- **Outbound SMTP**: Haraka relay on port 2525 (DKIM signing)
- **Reverse Proxy**: Caddy with auto-HTTPS
- **Auth**: JWT (jsonwebtoken) + bcryptjs
- **Validation**: express-validator + zod
- **Logging**: winston
- **Testing**: Jest 30 + ts-jest + supertest

## Architecture

```
Inbound email (port 25) → smtp-server → alias lookup (Redis cache → DB)
  → decrypt destination (AES-256-GCM) → forward via Haraka (port 2525, DKIM)

HTTP API (port 3000) → Express routes → controllers → Prisma/Redis
```

Five Docker containers: `app`, `postgres`, `redis`, `haraka`, `caddy`

## Common Commands

```bash
npm run dev              # Dev server with ts-node-dev
npm run build            # Compile TypeScript to dist/
npm start                # Run compiled dist/server.js
npm test                 # Run Jest tests
npm run test:coverage    # Tests with coverage report
npm run typecheck        # Type-check without emitting
npm run lint             # ESLint
npm run db:generate      # Generate Prisma client
npm run db:push          # Push schema to DB (no migration)
npm run db:migrate       # Create/apply migration (dev)
npm run db:migrate:prod  # Apply migrations (prod)
npm run db:seed          # Seed database
npm run db:studio        # Open Prisma Studio
docker-compose up -d     # Deploy full stack
```

## Project Structure

```
src/
  server.ts              # Entry point, startup, cleanup jobs
  app.ts                 # Express setup, middleware, security headers
  config/swagger.ts      # OpenAPI/Swagger config
  controllers/           # Business logic (alias, auth, domain, verify)
  routes/                # Express routers (public, auth, alias, domain, admin)
  services/              # Database, SMTP, email, Redis, domain, verification
  middleware/             # Auth (JWT), error handler, validation
  utils/                 # Encryption (AES-256-GCM), helpers, logger
  types/index.ts         # TypeScript interfaces
  __tests__/             # integration/, unit/, security/
prisma/
  schema.prisma          # 6 models: Domain, User, Alias, BlockedSender, EmailLog, VerificationToken
  seed.ts                # DB seeder
haraka/                  # Outbound SMTP relay config + DKIM keys
scripts/                 # deploy, backup, restore, encryption migrations, key rotation
public/                  # Static frontend (SPA)
```

## Database

Prisma 7 with PostgreSQL. Schema at `prisma/schema.prisma`.

**Key models**: Domain, User, Alias, BlockedSender, EmailLog, VerificationToken

**Encryption at rest**: Destination emails encrypted with AES-256-GCM. Per-alias keys derived via HKDF-SHA256 from `MASTER_ENCRYPTION_KEY`. Fields: `destinationEmail` (ciphertext), `destinationIv`, `destinationSalt`, `destinationAuthTag`.

**Email hashing**: HMAC-SHA256 (`destinationHash`, `emailHash`) for lookups without exposing plaintext.

## API Routes (prefix: `/api/v1`)

- **Public**: `POST /alias`, `GET/PUT/DELETE /manage/:token`, sender blocking, domain listing, health, stats
- **Auth**: signup, login, profile, change-password, delete account
- **Private aliases** (JWT): CRUD, toggle, stats, logs (paginated)
- **Admin** (JWT + admin): dashboard stats, user/alias management, logs, cleanup
- **Docs**: `GET /api/docs` (Swagger UI), `GET /api/docs.json`

## Key Environment Variables

Required: `MASTER_ENCRYPTION_KEY` (64 hex chars), `DATABASE_URL`, `JWT_SECRET`, `EMAIL_DOMAINS`

See `.env.example` and `.env.docker.example` for full reference.

## Security Notes

- Never log or expose plaintext destination emails
- `MASTER_ENCRYPTION_KEY` is critical - if lost, encrypted data is unrecoverable
- Management tokens are 48-hex-char (24 random bytes)
- Sender blocking supports glob patterns (ReDoS-safe)
- DKIM keys at `haraka/config/dkim/{domain}/`
- Rate limiting is Redis-backed (per endpoint, per alias, per IP)

## Development Guidelines

- Never push the `.claude/` directory (it's in `.gitignore`)
- Never commit generated agent/planning `.md` files
- Express 5 uses native promises - no need for async error wrappers
- Prisma 7 uses the adapter pattern (`@prisma/adapter-pg` + `pg` pool)
- Tests use `injectGlobals: false` - import `describe`, `it`, `expect` from `@jest/globals`
- `nanoid` is pinned to v3 (CommonJS compatible)
