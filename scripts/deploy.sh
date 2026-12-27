#!/bin/bash
# Backwards-compatible wrapper around scripts/rollout.sh
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "$SCRIPT_DIR/rollout.sh" "$@"
