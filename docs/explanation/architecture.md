# Architecture Overview

MakeAnon is designed as a small, single-host Docker Compose stack where one Node.js application process serves both the HTTP API/SPA and inbound SMTP, delegating outbound delivery and DKIM signing to Haraka.

## Container topology

```text
Internet
  ├─ HTTPS :80/:443 ──► caddy ──► app :3000 (Express API + static SPA)
  └─ SMTP  :25      ────────────► app :25   (smtp-server + STARTTLS)
                                    ├─ postgres :5432 (encrypted storage)
                                    ├─ redis    :6379 (alias/domain cache, rate limits, delivery dedup)
                                    └─ haraka   :2525 (DKIM signing → recipient MX)

certsync ── copies Caddy's Let's Encrypt cert ──► smtp_certs volume (/certs/smtp.{crt,key}) ──► app
```

- **Why Haraka for outbound?** Separating outbound relaying keeps DKIM key handling, queue retries, and direct MX delivery isolated from the API process.
- **Why `certsync`?** Caddy manages Let's Encrypt renewals inside a root-owned volume. `certsync` copies the cert/key with uid/gid `1001` ownership into `smtp_certs` as `/certs/smtp.{crt,key}`, and `app` reloads its TLS context periodically without restarting.
- **Why Express trusts only `loopback, uniquelocal`?** Public clients cannot spoof `X-Forwarded-For` to bypass IP rate limiting. Only Caddy on loopback or the Docker bridge network is trusted.

## Inbound SMTP pipeline

1. `onRcptTo` validates recipient syntax and checks active domains from PostgreSQL (cached in Redis for 5 minutes). Unknown aliases are **accepted** at `RCPT TO` so senders cannot enumerate valid aliases before `DATA`.
2. `readMessage` enforces both the single-message cap (`MAX_EMAIL_SIZE_BYTES`, default 25 MB) and a global in-flight byte budget (`SMTP_MAX_IN_FLIGHT_BYTES`, default 100 MB) across concurrent `onData` calls. Over-budget traffic is drained and answered with `452 4.3.1` so a burst of large attachments cannot OOM-kill the container.
3. While reading chunks, `readMessage` updates a SHA-256 hash incrementally instead of hashing a full 25 MB buffer synchronously after EOF, avoiding event-loop stalls.
4. `processEmail` looks up the alias (Redis cache → PostgreSQL). Unknown aliases are **not** written to `email_logs` so internet dictionary scans cannot fill PostgreSQL disk space.
5. Active/verified/expiry/owner/blocklist/rate-limit checks run in order. Blocked senders are checked against both envelope `MAIL FROM` and `From` headers using an iterative O(pattern × text) wildcard matcher (no regex backtracking).
6. For valid HTML emails, the forwarded banner is inserted immediately after the opening `<body>` tag (rather than before `<!DOCTYPE html>`) so strict mail clients preserve styles.
7. Delivery results are recorded in Redis for 24 hours by SHA-256 fingerprint (`Message-ID` + raw body hash + recipient) so partial SMTP retries skip already-delivered recipients.
8. A minimum processing duration (`MIN_PROCESSING_MS`, default 100 ms) reduces timing differences between existing and nonexistent aliases.
