#!/bin/bash
# MakeAnon Automated Rollout Script (test gate -> snapshot -> backup -> deploy -> smoke check -> auto-rollback)
#
# Usage:
#   ./scripts/rollout.sh [--with-e2e] [--skip-tests] [--allow-dirty] [--dry-run]

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
RELEASES_DIR="${RELEASES_DIR:-$PROJECT_DIR/.releases}"
ENV_FILE="${ENV_FILE:-$PROJECT_DIR/.env.docker}"
APP_CONTAINER="${APP_CONTAINER:-makeanon-app}"
HARAKA_CONTAINER="${HARAKA_CONTAINER:-makeanon-haraka}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3000/api/v1/health}"
DOMAINS_URL="${DOMAINS_URL:-http://127.0.0.1:3000/api/v1/domains}"
DOCS_URL="${DOCS_URL:-http://127.0.0.1:3000/api/docs.json}"
KEEP_RELEASES=5

WITH_E2E=false
SKIP_TESTS=false
ALLOW_DIRTY=false
DRY_RUN=false

for arg in "$@"; do
    case "$arg" in
        --with-e2e)    WITH_E2E=true ;;
        --skip-tests)  SKIP_TESTS=true ;;
        --allow-dirty) ALLOW_DIRTY=true ;;
        --dry-run)     DRY_RUN=true ;;
        -h|--help)
            echo "Usage: $0 [--with-e2e] [--skip-tests] [--allow-dirty] [--dry-run]"
            exit 0
            ;;
        *)
            echo "Unknown option: $arg" >&2
            exit 1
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

cd "$PROJECT_DIR"

# --- 1. Pre-flight checks ----------------------------------------------------
[ -f "$ENV_FILE" ] || fail "Missing $ENV_FILE (copy .env.docker.example and configure it first)"

set -a
# shellcheck source=/dev/null
source "$ENV_FILE"
set +a

MISSING_VARS=""
[ -z "${DB_PASSWORD:-}" ] && MISSING_VARS="$MISSING_VARS DB_PASSWORD"
[ -z "${JWT_SECRET:-}" ] && MISSING_VARS="$MISSING_VARS JWT_SECRET"
[ -z "${MASTER_ENCRYPTION_KEY:-}" ] && MISSING_VARS="$MISSING_VARS MASTER_ENCRYPTION_KEY"
[ -z "${PUBLIC_IP:-}" ] && MISSING_VARS="$MISSING_VARS PUBLIC_IP"
[ -n "$MISSING_VARS" ] && fail "Missing required env vars in $ENV_FILE:$MISSING_VARS"

if [ "$ALLOW_DIRTY" != true ] && command -v git >/dev/null && [ -d .git ]; then
    if [ -n "$(git status --porcelain)" ]; then
        fail "Working tree has uncommitted changes. Commit first or pass --allow-dirty."
    fi
fi

GIT_SHA="$(git rev-parse --short HEAD 2>/dev/null || echo 'nogit')"
RELEASE_ID="$(date +%Y%m%d_%H%M%S)_${GIT_SHA}"

log "${GREEN}Rollout $RELEASE_ID${NC} (dry_run=$DRY_RUN, with_e2e=$WITH_E2E, skip_tests=$SKIP_TESTS)"

if [ "$DRY_RUN" = true ]; then
    log "${YELLOW}[DRY RUN]${NC} Pre-flight OK. Would run tests, snapshot running images, back up Postgres, rebuild app/haraka, deploy, and smoke-check."
    exit 0
fi

# --- 2. Test gate (before touching production) -------------------------------
if [ "$SKIP_TESTS" = true ]; then
    log "${YELLOW}WARNING: --skip-tests passed; skipping test gate${NC}"
else
    log "${YELLOW}Running typecheck, build, and test suites...${NC}"
    npm run typecheck
    npm run build
    npm test

    if [ "$WITH_E2E" = true ]; then
        log "${YELLOW}Running live E2E suite against isolated makeanon-dev stack...${NC}"
        cleanup_dev() {
            docker compose -f docker-compose.dev.yml down -v >/dev/null 2>&1 || true
        }
        trap cleanup_dev EXIT
        docker compose -f docker-compose.dev.yml up -d --build --wait
        npm run test:e2e
        cleanup_dev
        trap - EXIT
    fi
fi

# --- 3. Capture rollback snapshot & pre-rollout DB backup --------------------
mkdir -p "$RELEASES_DIR"
chmod 700 "$RELEASES_DIR"

APP_ROLLBACK_IMAGE=""
HARAKA_ROLLBACK_IMAGE=""
BACKUP_FILE=""

if [ "$(docker inspect -f '{{.State.Running}}' "$APP_CONTAINER" 2>/dev/null || true)" = "true" ]; then
    PREV_APP_ID="$(docker inspect -f '{{.Image}}' "$APP_CONTAINER")"
    APP_ROLLBACK_IMAGE="makeanon-app:rollback-${RELEASE_ID}"
    docker tag "$PREV_APP_ID" "$APP_ROLLBACK_IMAGE"
    log "Tagged previous app image -> $APP_ROLLBACK_IMAGE"
fi

if [ "$(docker inspect -f '{{.State.Running}}' "$HARAKA_CONTAINER" 2>/dev/null || true)" = "true" ]; then
    PREV_HARAKA_ID="$(docker inspect -f '{{.Image}}' "$HARAKA_CONTAINER")"
    HARAKA_ROLLBACK_IMAGE="makeanon-haraka:rollback-${RELEASE_ID}"
    docker tag "$PREV_HARAKA_ID" "$HARAKA_ROLLBACK_IMAGE"
    log "Tagged previous haraka image -> $HARAKA_ROLLBACK_IMAGE"
fi

if [ "$(docker inspect -f '{{.State.Running}}' "${POSTGRES_CONTAINER:-makeanon-postgres}" 2>/dev/null || true)" = "true" ]; then
    log "${YELLOW}Taking verified pre-rollout database backup...${NC}"
    "$SCRIPT_DIR/backup.sh"
    BACKUP_FILE="$(find "$PROJECT_DIR/backups" -maxdepth 1 -type f -name 'makeanon_*.sql.gz' | sort -r | head -n 1 || true)"
    log "Recorded backup: ${BACKUP_FILE:-none}"
fi

MANIFEST="$RELEASES_DIR/${RELEASE_ID}.env"
cat > "$MANIFEST" <<EOF
RELEASE_ID="$RELEASE_ID"
GIT_SHA="$GIT_SHA"
CREATED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
APP_ROLLBACK_IMAGE="$APP_ROLLBACK_IMAGE"
HARAKA_ROLLBACK_IMAGE="$HARAKA_ROLLBACK_IMAGE"
BACKUP_FILE="$BACKUP_FILE"
EOF
ln -sfn "$MANIFEST" "$RELEASES_DIR/latest.env"

# --- 4. Build & roll out -----------------------------------------------------
log "${YELLOW}Building new app and haraka images...${NC}"
docker compose --env-file "$ENV_FILE" build app haraka
docker tag makeanon-app:latest "makeanon-app:${GIT_SHA}" || true
docker tag makeanon-haraka:latest "makeanon-haraka:${GIT_SHA}" || true

rollback_on_failure() {
    log "${RED}Rollout verification failed! Triggering automatic rollback...${NC}" >&2
    if [ -n "$APP_ROLLBACK_IMAGE" ] || [ -n "$HARAKA_ROLLBACK_IMAGE" ]; then
        "$SCRIPT_DIR/rollback.sh" "$RELEASE_ID" --auto || true
    else
        log "${YELLOW}No previous container images were running; cannot auto-rollback.${NC}" >&2
    fi
    exit 1
}

log "${YELLOW}Deploying updated containers...${NC}"
docker compose --env-file "$ENV_FILE" up -d --remove-orphans || rollback_on_failure

# --- 5. Post-deploy smoke verification ---------------------------------------
log "${YELLOW}Running post-deploy smoke checks...${NC}"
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
    log "${RED}Health check failed after 60s.${NC}" >&2
    docker compose --env-file "$ENV_FILE" logs --tail=50 app >&2 || true
    rollback_on_failure
fi

curl -fsS "$DOMAINS_URL" | grep -q '"success":true' || rollback_on_failure
curl -fsS "$DOCS_URL" | grep -q '"/alias"' || rollback_on_failure
docker exec "$HARAKA_CONTAINER" nc -z localhost 2525 || rollback_on_failure

log "${GREEN}Smoke checks passed! Rollout $RELEASE_ID succeeded.${NC}"

# --- 6. Prune old release snapshots (keep last $KEEP_RELEASES) ---------------
mapfile -t OLD_MANIFESTS < <(find "$RELEASES_DIR" -maxdepth 1 -type f -name '*.env' | sort -r | tail -n +$((KEEP_RELEASES + 1)))
for old in "${OLD_MANIFESTS[@]}"; do
    old_app="$(grep '^APP_ROLLBACK_IMAGE=' "$old" | cut -d'"' -f2 || true)"
    old_haraka="$(grep '^HARAKA_ROLLBACK_IMAGE=' "$old" | cut -d'"' -f2 || true)"
    [ -n "$old_app" ] && docker rmi "$old_app" >/dev/null 2>&1 || true
    [ -n "$old_haraka" ] && docker rmi "$old_haraka" >/dev/null 2>&1 || true
    rm -f -- "$old"
done

log "To roll back this release: ./scripts/rollback.sh $RELEASE_ID"
