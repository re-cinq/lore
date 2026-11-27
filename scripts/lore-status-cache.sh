#!/usr/bin/env bash
# Lore status cache — runs on Claude Code SessionStart (background)
# Queries /api/repo-status for the current repo, writes cache for the statusline.
# Fast (<1s) — single HTTP call.

API_URL="$(git config --global lore.api-url 2>/dev/null || echo '')"

# The person's pairing session (FR-359): OS credential store, then ~/.lore/session.json.
TOKEN=""
if [ -n "$API_URL" ]; then
  KEY="${API_URL%/}"
  if command -v secret-tool >/dev/null 2>&1; then
    TOKEN="$(secret-tool lookup service lore-session account "$KEY" 2>/dev/null || true)"
  elif command -v security >/dev/null 2>&1; then
    TOKEN="$(security find-generic-password -s lore-session -a "$KEY" -w 2>/dev/null || true)"
  fi
  SESSION_FILE="$HOME/.lore/session.json"
  if [ -z "$TOKEN" ] && [ -f "$SESSION_FILE" ] && [ ! -L "$SESSION_FILE" ]; then
    TOKEN="$(jq -r --arg u "$KEY" '.sessions[$u].token // empty' "$SESSION_FILE" 2>/dev/null || true)"
  fi
fi

# Detect current repo from git remote
REMOTE=$(git remote get-url origin 2>/dev/null || echo "")
[ -z "$REMOTE" ] && exit 0

REPO=$(echo "$REMOTE" | sed -E 's|.*[:/]([^/]+/[^/]+)$|\1|; s|\.git$||')
[ -z "$REPO" ] && exit 0

# Cache file keyed by repo hash (macOS: md5, Linux: md5sum)
HASH=$(echo -n "$REPO" | md5 2>/dev/null || echo -n "$REPO" | md5sum 2>/dev/null | cut -d' ' -f1)
CACHE="/tmp/lore-status-${HASH}.json"

if [ -n "$API_URL" ] && [ -n "$TOKEN" ]; then
  RESP=$(curl -sf --max-time 2 \
    -H "Authorization: Bearer ${TOKEN}" \
    "${API_URL}/api/repo-status?repo=${REPO}" 2>/dev/null || echo "")

  if [ -n "$RESP" ]; then
    echo "$RESP" | jq \
      --arg ts "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
      '. + {updated_at: $ts}' > "$CACHE" 2>/dev/null
    exit 0
  fi
fi

# Fallback: write minimal cache
cat > "$CACHE" <<EOF
{
  "repo": "${REPO}",
  "onboarded": false,
  "updated_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
EOF
