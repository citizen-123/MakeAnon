# MakeAnon Documentation

MakeAnon is a privacy-focused email masking and forwarding service. This documentation is organized according to the [Diátaxis](https://diataxis.fr/) framework into four quadrants based on what you need right now:

| Need | Quadrant | Purpose |
|------|----------|---------|
| Learn by doing | [Tutorials](#tutorials) | Step-by-step lessons to get a working result from scratch |
| Accomplish a task | [How-to guides](#how-to-guides) | Focused recipes for real-world operations |
| Look up facts | [Reference](#reference) | Exact, structured specifications of APIs, config, schema, and scripts |
| Understand why | [Explanation](#explanation) | Architecture, design trade-offs, and security model |

---

## Tutorials

- [Create and manage your first alias](tutorial/first-alias.md): walk through creating, verifying, using, blocking a sender on, and deleting an anonymous alias via the API.
- [Run MakeAnon locally for development](tutorial/local-dev-setup.md): clone the repo and run the test suite from a clean checkout.

## How-to guides

- [Deploy, roll out, and roll back in production](how-to/deploy-production.md): use Docker Compose and `scripts/rollout.sh` / `scripts/rollback.sh` with pre-deploy backups and smoke checks.
- [Configure DKIM keys and DNS records](how-to/configure-dkim-dns.md): generate RSA-2048 DKIM keys for Haraka and publish MX, A, SPF, DKIM, and DMARC records.
- [Manage senders, accounts, and private aliases](how-to/manage-senders-and-accounts.md): block senders with exact or glob patterns and manage account passwords and aliases.
- [Back up, restore, and rotate encryption keys](how-to/backup-restore-rotate-keys.md): run verified PostgreSQL backups and restore dumps, plus rotate `MASTER_ENCRYPTION_KEY`.

## Reference

- [API reference](reference/api.md): `/api/v1` endpoints, request/response envelopes, status codes, and OpenAPI docs path.
- [Configuration reference](reference/configuration.md): environment variables, defaults, and Docker-specific settings.
- [Database schema reference](reference/database-schema.md): tables, encrypted columns, constraints, and indexes for Prisma.
- [Scripts and testing reference](reference/cli-and-scripts.md): `npm` scripts, test suites, coverage thresholds, and operational scripts under `scripts/`.

## Explanation

- [Architecture overview](explanation/architecture.md): container topology, inbound/outbound mail flow, and SMTP memory/hashing design.
- [Security and privacy model](explanation/security-and-privacy.md): AES-256-GCM + HKDF-SHA256 encryption at rest, HMAC-SHA256 blind lookups, non-enumeration, and rate-limiting trade-offs.
- [Alias lifecycle and cleanup](explanation/alias-lifecycle.md): how verification windows and retention work, plus retry deduplication during hourly cleanup.

---

*Interactive OpenAPI docs are served live at [`/api/docs`](https://makeanon.info/api/docs) (JSON at [`/api/docs.json`](https://makeanon.info/api/docs.json)).*

![MakeAnon Service Statistics](img/stats.png)
