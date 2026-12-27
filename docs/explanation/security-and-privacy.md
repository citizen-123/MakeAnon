# Security and Privacy Model

MakeAnon assumes the database or logs may eventually be inspected, so plaintext destination addresses and user emails are kept out of storage, caches, and logs.

## Encryption at rest (AES-256-GCM + HKDF-SHA256)

Every alias and user email gets a unique encryption key derived from `MASTER_ENCRYPTION_KEY`:

1. Generate a random 32-byte salt and 16-byte IV per record.
2. Derive a 32-byte key via `HKDF-SHA256(masterKey, salt, "makeanon-alias-<id>")`.
3. Encrypt with AES-256-GCM and store ciphertext, IV, salt, and GCM auth tag (base64).

Compromising one record's ciphertext/salt does not reveal another's key, and GCM rejects tampered rows on decryption. On startup, `verifyEncryptionSetup()` runs an encrypt/decrypt round-trip and exits immediately if the key is missing or broken.

## Blind lookups (HMAC-SHA256)

To count aliases per email or look up users by address without storing plaintext, MakeAnon stores `HMAC-SHA256(normalizedEmail, MASTER_ENCRYPTION_KEY)` in `destinationHash` and `emailHash`. Because it is keyed by `MASTER_ENCRYPTION_KEY`, rainbow tables against the database alone are ineffective.

## Token & authentication design

- **Management tokens** are 24 random bytes (48 hex chars). Emails place the token in the URL fragment (`/#manage?token=...`) so browsers do not send it in HTTP requests or access logs.
- **Verification tokens** store only the HMAC hash of the target email. Consumption uses a conditional `updateMany({ where: { id, usedAt: null } })` so concurrent clicks cannot both consume the token.
- **JWTs** contain only `{ id, tv }` (signed HS256, algorithm pinned). `email`, `isAdmin`, and `isActive` are always loaded from PostgreSQL. Changing a password increments `User.tokenVersion`, revoking every older token immediately.
- **Login timing** always performs exactly one cost-12 bcrypt comparison (against a dummy hash when the user does not exist) and returns one generic `401` message.

## Non-enumeration & privacy-safe logging

- `POST /api/v1/verify/resend` and `POST /api/v1/management-link` return the same generic `200` message regardless of whether the alias exists or mail sending succeeded.
- `EmailLog.subject` is always stored as `null`.
- Sender addresses in `EmailLog` are masked (`j*****e@gmail.com`).
- Error strings from SMTP or processing are truncated and scrubbed by `scrubEmailAddresses()` before logging or storing.
- Unknown-alias SMTP probes are not inserted into `email_logs`.

## Rate limiting trade-offs

- HTTP endpoints use `lazyLimiter`: shared Redis store when Redis is ready, automatic in-memory fallback when Redis is down (retrying Redis every 10 seconds).
- `POST /api/v1/alias` combines an HTTP `lazyLimiter` (per-IP, in-memory fallback) with a Redis `checkRateLimit` (per destination-email HMAC).
- Inbound SMTP forwarding (`checkRateLimit`) **fails open** if Redis is unavailable so temporary cache outages do not silently drop real email.
