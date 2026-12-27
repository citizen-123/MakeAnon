# Back Up, Restore, and Rotate Encryption Keys

## Take a verified database backup

```sh
./scripts/backup.sh
```

By default, dumps are written to `backups/makeanon_YYYYMMDD_HHMMSS.sql.gz` (permissions `0600`). The script checks that the file is non-empty and passes `gzip -t`. It also checks for the `PostgreSQL database dump complete` marker before rotating out backups beyond the last 14.

To store backups in another directory:

```sh
./scripts/backup.sh /path/to/backups
```

## Restore a database backup

```sh
./scripts/restore.sh backups/makeanon_YYYYMMDD_HHMMSS.sql.gz
```

## Rotate `MASTER_ENCRYPTION_KEY`

> Always take a verified backup with `./scripts/backup.sh` before rotating keys, and stop write traffic (`docker compose stop app`) during the live run.

1. Generate a new 32-byte hex key:
   ```sh
   NEW_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
   ```
2. Run a read-only dry run first to verify the old key decrypts every row and the new key round-trips cleanly:
   ```sh
   OLD_MASTER_ENCRYPTION_KEY="$OLD_KEY" MASTER_ENCRYPTION_KEY="$NEW_KEY" \
     DATABASE_URL="$DATABASE_URL" \
     npx ts-node scripts/rotate-key.ts --dry-run
   ```
3. Perform the live rotation inside one locked PostgreSQL transaction:
   ```sh
   OLD_MASTER_ENCRYPTION_KEY="$OLD_KEY" MASTER_ENCRYPTION_KEY="$NEW_KEY" \
     DATABASE_URL="$DATABASE_URL" \
     npx ts-node scripts/rotate-key.ts
   ```
   All unused verification tokens are deleted because their HMAC hashes depend on the old key.
4. Update `MASTER_ENCRYPTION_KEY` in `.env.docker`, restart `app`, and flush cached alias entries in Redis:
   ```sh
   docker compose --env-file .env.docker up -d app
   docker exec makeanon-redis redis-cli FLUSHDB
   ```
5. Keep `$OLD_KEY` backed up until you confirm forwarding and login work end-to-end.
