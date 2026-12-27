# Scripts and Testing Reference

## `npm` scripts

| Script | Command | Purpose |
|--------|---------|---------|
| `dev` | `node --watch -r ts-node/register/transpile-only src/server.ts` | Local dev server with auto-restart |
| `build` | `tsc` | Compile TypeScript to `dist/` |
| `start` | `node dist/server.js` | Run compiled production server |
| `typecheck` | `tsc --noEmit` | Type-check without emitting |
| `lint` / `lint:fix` | `eslint src` | Lint source files |
| `clean` | `rm -rf dist` | Remove compiled output |
| `db:generate` | `prisma generate` | Generate Prisma client |
| `db:push` | `prisma db push` | Sync schema without migration files |
| `db:migrate` | `prisma migrate dev` | Create/apply dev migration |
| `db:migrate:prod` | `prisma migrate deploy` | Apply migrations in production |
| `db:studio` | `prisma studio` | Open Prisma Studio |
| `dev:up` / `dev:down` / `dev:reset` / `dev:logs` | `docker compose -f docker-compose.dev.yml ...` | Manage isolated dev/E2E Docker stack |
| `rollout` | `./scripts/rollout.sh` | Automated production rollout |
| `rollback` | `./scripts/rollback.sh` | Production rollback |

## Test scripts & suites

`jest.config.js` uses `injectGlobals: false` (import helpers from `@jest/globals`) and excludes `src/__tests__/e2e/` from default `npm test`.

| Script | Path | Purpose |
|--------|------|---------|
| `npm test` | `src/__tests__/**/*.test.ts` (excl. `e2e/`) | All mocked/fast suites |
| `npm run test:unit` | `src/__tests__/unit` | Utilities, middleware, services, controllers, rollout script |
| `npm run test:integration` | `src/__tests__/integration` | Express routes + middleware + mocked DB/Redis |
| `npm run test:functional` | `src/__tests__/functional` | Stateful end-to-end consumer workflows |
| `npm run test:contract` | `src/__tests__/contract` | OpenAPI 3.0 spec, JSON envelopes, error & security header contracts |
| `npm run test:smoke` | `src/__tests__/smoke` | Fast deterministic boot/health/SPA/error checks |
| `npm run test:security` | `src/__tests__/security` | Security controls and injection/header checks |
| `npm run test:regression` | `src/__tests__/regression` | Regressions from past audits |
| `npm run test:e2e` | `src/__tests__/e2e/*.e2e.test.ts` | Live-stack tests against `makeanon-dev` (`127.0.0.1:3100`) |
| `npm run test:coverage` | All non-E2E | Runs `npm test` with coverage report and enforces thresholds |

Current global coverage thresholds (`jest.config.js`):

| Metric | Threshold | Measured (36 suites, 558 tests) |
|--------|-----------|---------------------------------|
| Statements | `85%` | `91.58%` |
| Branches | `80%` | `84.24%` |
| Functions | `90%` | `95.47%` |
| Lines | `85%` | `92.17%` |

## Operational scripts (`scripts/`)

| Script | Purpose |
|--------|---------|
| `rollout.sh` | Pre-flight checks → typecheck/build/test → tag rollback images → verified backup → rebuild/deploy → smoke checks → auto-rollback on failure |
| `rollback.sh` | Restore previous `makeanon-app` and `makeanon-haraka` images from `.releases/<RELEASE_ID>.env` |
| `deploy.sh` | Backwards-compatible wrapper around `rollout.sh` |
| `backup.sh` | Verified `pg_dump` gzip backup with `0600` permissions; rotates to keep last 14 |
| `restore.sh` | Restore a gzipped PostgreSQL backup |
| `rotate-key.ts` | Transactional `MASTER_ENCRYPTION_KEY` rotation (`--dry-run`, `--skip-broken`) |
| `docker-entrypoint.sh` | Wait for PostgreSQL, run `prisma db push` (without `--accept-data-loss`), exec server |
| `migrate-encrypt-emails.ts` | One-time migration for unencrypted alias destinations |
| `migrate-encrypt-user-emails.ts` | One-time migration for unencrypted user emails |
| `migrate-to-docker.sh` | Helper for moving a host deployment into Docker Compose |
