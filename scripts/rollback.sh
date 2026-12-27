#!/bin/bash
# MakeAnon Rollback Script
#
# Usage:
#   ./scripts/rollback.sh --list
#   ./scripts/rollback.sh [release-id] [--auto] [--restore-db]
#
# Restores the tagged pre-rollout Docker images without rebuilding and verifies
# /api/v1/health. Database rollback is opt-in via --restore-db so rolling back
# application code never discards new mail/aliases unless explicitly requested.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
RELEASES_DIR="${RELEASES_DIR:-$PROJECT_DIR/.releases}"
ENV_FILE="${ENV_FILE:-$PROJECT_DIR/.env.docker}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3000/api/v1/health}"

LIST_ONLY=false
AUTO_MODE=false
RESTORE_DB=false
TARGET_ID=""

for arg in "$@"; do
    case "$arg" in
        --list)       LIST_ONLY=true ;;
        --auto)       AUTO_MODE=true ;;
        --restore-db) RESTORE_DB=true ;;
        -h|--help)
            echo "Usage: $0 [--list | [release-id] [--auto] [--restore-db]]"
            exit 0
            ;;
        *)
            [ -z "$TARGET_ID" ] && TARGET_ID="$arg" || { echo "Unexpected arg: $arg" >&2; exit 1; }
            ;;
    esac
done

if [ -t 1 ]; then
    RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
else
    RED=''; GREEN=''; YELLOW=''; NC=''
fi

log()  { echo -e "[$(date '+%H:%M:%S')] $*"; }
fail() { log "${RED}ERROR:${NC} $*" >&2; exit 1; }

if [ "$LIST_ONLY" = true ]; then
    if [ ! -d "$RELEASES_DIR" ]; then
        echo "No releases recorded yet."
        exit 0
    fi
    echo "Available rollback snapshots:"
    find "$RELEASES_DIR" -maxdepth 1 -type f -name '*.env' | sort -r | while read -r f; do
        id="$(basename "$f" .env)"
        created="$(grep '^CREATED_AT=' "$f" | cut -d'"' -f2 || true)"
        backup="$(grep '^BACKUP_FILE=' "$f" | cut -d'"' -f2 || true)"
        printf "  %-26s  created=%-20s  backup=%s\n" "$id" "$created" "${backup:-none}"
    done
    exit 0
fi

if [ -n "$TARGET_ID" ]; then
    MANIFEST="$RELEASES_DIR/${TARGET_ID}.env"
else
    MANIFEST="$RELEASES_DIR/latest.env"
fi

[ -f "$MANIFEST" ] || fail "Release manifest not found: $MANIFEST (run '$0 --list')"

# shellcheck source=/dev/null
source "$MANIFEST"

log "${YELLOW}Rolling back release ${RELEASE_ID:-unknown} (auto=$AUTO_MODE, restore_db=$RESTORE_DB)...${NC}"

if [ "$AUTO_MODE" != true ]; then
    read -r -p "Restore previous container images for release $RELEASE_ID? (yes/no): " CONFIRM
    [ "$CONFIRM" = "yes" ] || { echo "Rollback cancelled."; exit 0; }
fi

RESTORED_ANY=false
if [ -n "${APP_ROLLBACK_IMAGE:-}" ]; then
    docker image inspect "$APP_ROLLBACK_IMAGE" >/dev/null 2>&1 \
        || fail "Rollback image missing: $APP_ROLLBACK_IMAGE"
    docker tag "$APP_ROLLBACK_IMAGE" makeanon-app:latest
    RESTORED_ANY=true
fi

if [ -n "${HARAKA_ROLLBACK_IMAGE:-}" ]; then
    docker image inspect "$HARAKA_ROLLBACK_IMAGE" >/dev/null 2>&1 \
        || fail "Rollback image missing: $HARAKA_ROLLBACK_IMAGE"
    docker tag "$HARAKA_ROLLBACK_IMAGE" makeanon-haraka:latest
    RESTORED_ANY=true
fi

[ "$RESTORED_ANY" = true ] || fail "Manifest $MANIFEST has no rollback image tags recorded"

if [ "$RESTORE_DB" = true ]; then
    [ -n "${BACKUP_FILE:-}" ] && [ -f "$BACKUP_FILE" ] \
        || fail "Backup file not available for --restore-db: ${BACKUP_FILE:-none}"
    log "${YELLOW}Restoring pre-rollout database backup: $BACKUP_FILE${NC}"
    RESTART_APP=false "$SCRIPT_DIR/restore.sh" "$BACKUP_FILE"
fi

cd "$PROJECT_DIR"
log "${YELLOW}Recreating app and haraka containers from rolled-back images...${NC}"
docker compose --env-file "$ENV_FILE" up -d --no-deps --force-recreate app haraka

HEALTHY=false
for _ in $(seq 1 30); do
    BODY="$(curl -fsS "$HEALTH_URL" 2>/dev/null || true)"
    if echo "$BODY" | grep -q '"status":"healthy"'; then
        HEALTHY=true
        break
    fi
    sleep 2
done

if [ "$HEALTHY" != true ]; then
    fail "Rollback containers did not become healthy within 60s! Inspect 'docker compose logs app'."
fi

log "${GREEN}Rollback to pre-${RELEASE_ID} images succeeded and passed health checks!${NC}"
if [ "$RESTORE_DB" != true ] && [ -n "${BACKUP_FILE:-}" ]; then
    log "Database was left intact. To also restore pre-rollout DB: ./scripts/restore.sh $BACKUP_FILE"
fi
