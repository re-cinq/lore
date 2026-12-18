#!/usr/bin/env bash
set -euo pipefail

if ! command -v node >/dev/null 2>&1; then
  echo "[lore] Error: 'node' is required but not found." >&2
  echo "  Hint: Install Node.js >= 22 from https://nodejs.org" >&2
  exit 1
fi

exec npx -y @re-cinq/lore-mcp@latest setup "$@"
