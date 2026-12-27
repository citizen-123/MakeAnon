# Deploy, Roll Out, and Roll Back in Production

Use this guide to deploy MakeAnon with Docker Compose and `scripts/rollout.sh`, and to roll back if a release fails checks.

## Initial setup

1. Copy `.env.docker.example` to `.env.docker` and set all required variables:
   - `DB_PASSWORD`
   - `JWT_SECRET`
   - `MASTER_ENCRYPTION_KEY` (64 hex chars; back this up securely)
   - `PUBLIC_IP` (server's public IPv4 for Haraka SPF checks)
   - `EMAIL_DOMAINS`, `DOMAIN`, `BASE_URL`, `ACME_EMAIL`
2. Ensure DKIM keys exist for every alias domain (see [Configure DKIM keys and DNS records](configure-dkim-dns.md)).
3. Ensure inbound ports `25` (SMTP), `80` (HTTP), and `443` (HTTPS) are open.

## Roll out a release

Commit your changes first (or pass `--allow-dirty` only when intentional), then run:

```sh
./scripts/rollout.sh
```

Useful flags:

| Flag | Effect |
|------|--------|
| `--dry-run` | Run pre-flight checks without touching Docker or backups |
| `--with-e2e` | Boot `docker-compose.dev.yml` and run `npm run test:e2e` before deploying |
| `--skip-tests` | Skip typecheck, build, and Jest (emergency use only) |
| `--allow-dirty` | Allow running with uncommitted changes in the working tree |

`rollout.sh` automatically:
1. Validates required vars in `.env.docker`.
2. Runs `npm run typecheck`, `npm run build`, and `npm test`.
3. Tags the currently running `makeanon-app` and `makeanon-haraka` images for rollback.
4. Takes a verified PostgreSQL backup via `scripts/backup.sh`.
5. Rebuilds `app` and `haraka` and brings the stack up with `docker compose up -d --remove-orphans`.
6. Smoke-checks `/api/v1/health`, `/api/v1/domains`, `/api/docs.json`, and Haraka port `2525`.
7. Automatically rolls back if any smoke check fails.

## Roll back a release

List the release manifests saved under `.releases/`:

```sh
ls -lt .releases/
```

Roll back to the latest (or a specific) release ID:

```sh
./scripts/rollback.sh latest
./scripts/rollback.sh 20261227_023420_da98104
```

## Notes on TLS certificates

`certsync` copies Caddy's Let's Encrypt certificate for `${DOMAIN}` into the shared `smtp_certs` volume as `/certs/smtp.crt` and `/certs/smtp.key`. If an older `.env.docker` overrides `SMTP_TLS_KEY_PATH` or `SMTP_TLS_CERT_PATH` to `/certs/makeanon.info.*`, update it to `/certs/smtp.*` (or remove the override).
