# Alias Lifecycle and Cleanup

Understanding how aliases transition between states explains why verification, disabling, expiry, and hourly cleanup behave the way they do.

## State transitions

```text
Created (REQUIRE_EMAIL_VERIFICATION=true)
  └─► Unverified & Inactive  ──(verify token within 72h)──► Active & Verified
        │                                                       │
        └─(72h elapsed)──► Deleted by cleanup                   ├─(disable)──► Inactive (disabledAt set)
                                                                │                ├─(enable)──► Active (disabledAt cleared)
                                                                │                └─(30d elapsed)──► Deleted by cleanup
                                                                └─(expiresAt passed)──► Deleted (when DELETE_EXPIRED_ALIASES=true)
```

Private aliases created for the account's own already-verified email skip verification and start active immediately. Any other destination must verify ownership first.

## Why batched cleanup avoids drift

`deleteAliasesWhere` deletes matching aliases in batches of 500:

1. After deleting each batch, it invalidates every deleted address from the Redis alias cache so SMTP forwarding stops immediately.
2. Rather than decrementing `Domain.aliasCount` by the batch size (which can drift under concurrent user deletes), it recalculates `aliasCount` from `prisma.alias.count({ where: { domainId } })` for each affected domain.
3. If concurrent deletes remove every row in the current batch between `findMany` and `deleteMany`, cleanup continues to the next batch rather than stopping early. A cap of 5 consecutive empty deletes prevents an unexpected undeletable row from looping forever.

## Hourly sweep targets

`runCleanup()` runs on startup's interval (`CLEANUP_INTERVAL_HOURS`, default `1`) and on demand via `POST /api/v1/admin/cleanup`:

- Expired verification tokens (`expiresAt < now`)
- Expired aliases (`expiresAt < now`, unless `DELETE_EXPIRED_ALIASES=false`)
- Unverified aliases older than 72 hours
- Disabled aliases older than 30 days (`disabledAt < now - 30d`)
- `email_logs` older than `LOG_RETENTION_DAYS` (default `30`; `0` disables)
