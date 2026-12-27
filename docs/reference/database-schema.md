# Database Schema Reference

PostgreSQL 17 managed via Prisma 7 (`prisma/schema.prisma`) using `@prisma/adapter-pg`.

## Models

| Model | Table | Key Columns | Unique Constraints | Explicit Indexes |
|-------|-------|-------------|--------------------|------------------|
| `Domain` | `domains` | `id`, `domain`, `description`, `isActive`, `isDefault`, `isPublic`, `aliasCount` | `domain` | `isActive`, `isPublic` |
| `User` | `users` | `id`, `email`, `emailHash`, `emailIv`, `emailSalt`, `emailAuthTag`, `isEmailEncrypted`, `password`, `name`, `isActive`, `isAdmin`, `emailVerified`, `tokenVersion`, `maxAliases` | `emailHash` | *(covered by unique)* |
| `VerificationToken` | `verification_tokens` | `id`, `email` (HMAC), `token`, `type`, `metadata` (JSON), `expiresAt`, `usedAt` | `token` | `email`, `expiresAt` |
| `Alias` | `aliases` | `id`, `alias`, `domainId`, `fullAddress`, `destinationEmail`, `destinationIv`, `destinationSalt`, `destinationAuthTag`, `isEncrypted`, `destinationHash`, `emailVerified`, `label`, `description`, `isActive`, `isPrivate`, `managementToken`, `forwardCount`, `lastForwardAt`, `blockedCount`, `disabledAt`, `replyEnabled`, `replyPrefix`, `userId`, `expiresAt` | `fullAddress`, `managementToken`, `replyPrefix`, `(alias, domainId)` | `destinationHash`, `userId`, `domainId`, `isActive`, `expiresAt` |
| `BlockedSender` | `blocked_senders` | `id`, `aliasId`, `email`, `isPattern`, `reason` | `(aliasId, email)` | *(covered by unique leftmost prefix)* |
| `EmailLog` | `email_logs` | `id`, `fromEmail` (masked), `toAlias`, `subject` (always `null`), `messageId`, `sizeBytes`, `status`, `error`, `processingTime`, `aliasId`, `userId` | (none) | `aliasId`, `userId`, `createdAt`, `status`, `fromEmail` |

Redundant indexes previously duplicating `@unique` / leftmost-prefix constraints (`User.emailHash`, `VerificationToken.token`, `Alias.managementToken`, `Alias.alias`, `BlockedSender.aliasId`) have been removed from `prisma/schema.prisma`.

## Encrypted field layout (`Alias` and `User`)

| Column (`Alias`) | Column (`User`) | Encoding | Meaning |
|------------------|-----------------|----------|---------|
| `destinationEmail` | `email` | Base64 | AES-256-GCM ciphertext (plaintext only on legacy rows where encryption flag is `false`) |
| `destinationIv` | `emailIv` | Base64 | 16-byte random initialization vector |
| `destinationSalt` | `emailSalt` | Base64 | 32-byte random HKDF salt |
| `destinationAuthTag` | `emailAuthTag` | Base64 | 16-byte authentication tag (GCM) |
| `isEncrypted` | `isEmailEncrypted` | Boolean | `true` when encrypted with AES-256-GCM |
| `destinationHash` | `emailHash` | Hex | HMAC-SHA256(lowercase trimmed email, `MASTER_ENCRYPTION_KEY`) |

## Relations & cascading rules

- `Alias.domainId` → `Domain.id` (deletion blocked in app layer when aliases exist)
- `Alias.userId` → `User.id` (`onDelete: Cascade`; `deleteAccount` also deletes aliases explicitly inside a transaction to decrement `Domain.aliasCount`)
- `BlockedSender.aliasId` → `Alias.id` (`onDelete: Cascade`)
- `EmailLog.aliasId` → `Alias.id` (`onDelete: SetNull`)
- `EmailLog.userId` → `User.id` (`onDelete: SetNull`)
