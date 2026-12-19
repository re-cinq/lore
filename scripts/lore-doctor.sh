#!/usr/bin/env bash
# lore-doctor — health check for the Lore platform installation
# Run standalone or as part of setup

PASS=0
FAIL=0

check() {
  local label="$1"; shift
  if "$@" >/dev/null 2>&1; then
    printf '  \xe2\x9c\x93  %s\n' "$label"
    PASS=$((PASS + 1))
  else
    printf '  \xe2\x9c\x97  %s\n' "$label"
    FAIL=$((FAIL + 1))
    return 1
  fi
}

echo "[lore] Running diagnostics..."
echo ""

# 1. MCP adapter entry point (local stdio; proxies to the Lore API)
check "MCP adapter installed (~/.lore/bin/lore-mcp)" \
  test -f "$HOME/.lore/bin/lore-mcp" || \
  echo "     Fix: npx -y @re-cinq/lore-mcp@latest setup"

# Node 22 or newer (the npx-installed adapter runs on it)
node_major() {
  local v
  v="$(node -v 2>/dev/null)" || return 1
  NODE_FOUND="${v#v}"
  [ "${NODE_FOUND%%.*}" -ge 22 ] 2>/dev/null
}
NODE_FOUND="not found"
if node_major; then
  printf '  \xe2\x9c\x93  %s\n' "Node $NODE_FOUND (22 or newer)"
  PASS=$((PASS + 1))
else
  printf '  \xe2\x9c\x97  %s\n' "Node 22 or newer required (found: $NODE_FOUND)"
  echo "     Fix: install Node 22+ (https://nodejs.org)"
  FAIL=$((FAIL + 1))
fi

# The node and npx paths registered for lore-context (LORE_NODE, LORE_NPX in ~/.claude.json)
for var in LORE_NODE LORE_NPX; do
  [ -f "$HOME/.claude.json" ] || break
  path="$(node -e 'try{const e=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).mcpServers["lore-context"].env;process.stdout.write(e[process.argv[2]]||"")}catch{}' "$HOME/.claude.json" "$var" 2>/dev/null || true)"
  [ -n "$path" ] || continue
  if [ -f "$path" ] && [ -x "$path" ]; then
    printf '  \xe2\x9c\x93  %s\n' "$var exists ($path)"
    PASS=$((PASS + 1))
  else
    printf '  \xe2\x9c\x97  %s\n' "$var is registered but missing: $path"
    echo "     Fix: re-run: npx -y @re-cinq/lore-mcp setup"
    FAIL=$((FAIL + 1))
  fi
done

# A user's .npmrc can send the @re-cinq scope to a private registry (spec edge case)
if command -v npm >/dev/null 2>&1; then
  if SCOPE_REGISTRY="$(npm config get @re-cinq:registry 2>/dev/null)"; then
    SCOPE_OK=1
  else
    SCOPE_OK=0
    SCOPE_REGISTRY="(npm config get @re-cinq:registry failed)"
  fi
  case "$SCOPE_OK:${SCOPE_REGISTRY%/}" in
    1:|1:undefined|1:null|1:https://registry.npmjs.org)
      printf '  \xe2\x9c\x93  %s\n' "@re-cinq registry is npmjs.org (or unset)"
      PASS=$((PASS + 1))
      ;;
    *)
      printf '  \xe2\x9c\x97  %s\n' "@re-cinq registry points elsewhere: $SCOPE_REGISTRY"
      echo "     Fix: remove the @re-cinq:registry line from your .npmrc"
      FAIL=$((FAIL + 1))
      ;;
  esac
fi

# The installed version (~/.lore/installed.json) must match the adapter's
if [ -f "$HOME/.lore/installed.json" ] && command -v npm >/dev/null 2>&1; then
  INSTALLED_VERSION="$(node -e 'try{process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).version||""))}catch{}' "$HOME/.lore/installed.json" 2>/dev/null || true)"
  ADAPTER_VERSION="$(npm view @re-cinq/lore-mcp version 2>/dev/null | tr -d '[:space:]"' || true)"
  if [ -n "$INSTALLED_VERSION" ] && [ -n "$ADAPTER_VERSION" ]; then
    if [ "$INSTALLED_VERSION" = "$ADAPTER_VERSION" ]; then
      printf '  \xe2\x9c\x93  %s\n' "Installed version matches the adapter ($ADAPTER_VERSION)"
      PASS=$((PASS + 1))
    else
      printf '  \xe2\x9c\x97  %s\n' "Installed version $INSTALLED_VERSION differs from the adapter's $ADAPTER_VERSION (installed.json)"
      echo "     Fix: re-run: npx -y @re-cinq/lore-mcp setup"
      FAIL=$((FAIL + 1))
    fi
  else
    printf '  \xe2\x9c\x97  %s\n' "Could not read the version from installed.json or the adapter's version (npm view)"
    echo "     Fix: re-run: npx -y @re-cinq/lore-mcp setup"
    FAIL=$((FAIL + 1))
  fi
fi

# The old git checkout is no longer used by the npx install (informational, never a fail)
if [ -d "$HOME/.re-cinq/lore" ]; then
  printf '  \xe2\x97\x8b  %s\n' "The old checkout at ~/.re-cinq/lore can be deleted (the npx install does not use it)"
fi

# 2. specify CLI (optional — warn but don't count as failure)
if command -v specify >/dev/null 2>&1; then
  printf '  \xe2\x9c\x93  %s\n' "specify CLI installed"
  PASS=$((PASS + 1))
else
  printf '  \xe2\x97\x8b  %s\n' "specify CLI not installed (optional)"
  echo "     Install: pipx install specify-cli  OR  uv tool install specify-cli"
fi

# 4. Git connectivity (test SSH — GitHub returns exit 1 but prints "successfully" on success).
# Bound the attempt with ssh's own BatchMode + ConnectTimeout rather than the external
# `timeout` binary, which is absent on macOS (GNU coreutils ships it as `gtimeout`).
git_ssh_ok() {
  ssh -o BatchMode=yes -o ConnectTimeout=5 -T "git@${GITHUB_HOST:-github.com}" 2>&1 | grep -qi "successfully" 2>/dev/null
}
check "Git can reach ${GITHUB_HOST:-github.com} (SSH)" \
  git_ssh_ok || \
  echo "     Fix: check SSH key config (ssh -T git@${GITHUB_HOST:-github.com})"

# 5. Platform hooks (run from ~/.lore/bin)
check "Platform hooks installed" \
  grep -q "\.lore/bin" "$HOME/.claude/settings.json" 2>/dev/null || \
  echo "     Fix: npx -y @re-cinq/lore-mcp@latest setup"

# 6. Platform skills — every skill ~/.lore/installed.json lists must be installed AND
# match its digest there. A stale copy is worse than a missing one: /lore-help
# would document behaviour the installed skill does not have.
check_skills() {
  node -e '
    const fs = require("fs"), path = require("path"), crypto = require("crypto");
    const [installedFile, skillsDir] = process.argv.slice(1);
    const walk = (dir, base = "") => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(path.join(dir, e.name), base + e.name + "/") : [base + e.name]);
    const info = JSON.parse(fs.readFileSync(installedFile, "utf8"));
    const skills = info.skills || [];
    if (!skills.length) process.exit(1);
    for (const name of skills) {
      const dir = path.join(skillsDir, name);
      if (!fs.existsSync(dir)) process.exit(1);
      const hash = crypto.createHash("sha256");
      for (const f of walk(dir).sort()) hash.update(f + "\0").update(fs.readFileSync(path.join(dir, f)));
      if (hash.digest("hex") !== (info.digests || {})[name]) process.exit(1);
    }
  ' "$HOME/.lore/installed.json" "$HOME/.claude/skills"
}
check "Platform skills installed and current (/lore-help lists them)" \
  check_skills || \
  echo "     Fix: npx -y @re-cinq/lore-mcp@latest setup (refreshes changed skills)"

# 7. Agent ID
check "Agent ID configured" \
  test -f "$HOME/.lore/agent-id" || \
  echo "     Fix: npx -y @re-cinq/lore-mcp@latest setup or: mkdir -p ~/.lore && uuidgen > ~/.lore/agent-id"

mcp_registered() {
  command -v claude >/dev/null 2>&1 || return 1
  (cd "$HOME" && claude mcp get lore-context)
}
check "lore-context MCP server registered for every repo (claude mcp get from \$HOME)" \
  mcp_registered || \
  echo "     Fix: npx -y @re-cinq/lore-mcp@latest setup (registers lore-context at user scope)"

LORE_API_URL="${LORE_API_URL:-$(git config --global lore.api-url 2>/dev/null || true)}"
# The person's pairing session (FR-359): OS credential store, then ~/.lore/session.json.
resolve_session() {
  local url="${1%/}" token=""
  [ -n "$url" ] || return 0
  if command -v secret-tool >/dev/null 2>&1; then
    token="$(secret-tool lookup service lore-session account "$url" 2>/dev/null || true)"
  elif command -v security >/dev/null 2>&1; then
    token="$(security find-generic-password -s lore-session -a "$url" -w 2>/dev/null || true)"
  fi
  local file="$HOME/.lore/session.json"
  if [ -z "$token" ] && [ -f "$file" ] && [ ! -L "$file" ] && command -v jq >/dev/null 2>&1; then
    token="$(jq -r --arg u "$url" '.sessions[$u].token // empty' "$file" 2>/dev/null || true)"
  fi
  printf '%s' "$token"
}
LORE_TOKEN="$(resolve_session "$LORE_API_URL")"
check "Lore API URL configured" \
  test -n "$LORE_API_URL" || \
  echo "     Fix: LORE_API_URL=https://LORE_API_DOMAIN npx -y @re-cinq/lore-mcp@latest setup"
check "Lore API token configured" \
  test -n "$LORE_TOKEN" || \
  echo "     Fix: sign in with the lore_sign_in tool of the lore-context MCP server"

# The installed release must not be below the oldest one lore-api serves (X-Lore-Oldest-Adapter, on every /api answer, a 401 too)
if [ -n "$LORE_API_URL" ] && [ -f "$HOME/.lore/installed.json" ]; then
  OLDEST_SERVED="$(curl -s -o /dev/null -D - -m 10 ${LORE_TOKEN:+-H "Authorization: Bearer $LORE_TOKEN"} "${LORE_API_URL%/}/api/agent-stats" 2>/dev/null | tr -d '\r' | sed -n 's/^[Xx]-[Ll]ore-[Oo]ldest-[Aa]dapter: *//p' | head -1 || true)"
  INSTALLED_NOW="$(node -e 'try{process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).version||""))}catch{}' "$HOME/.lore/installed.json" 2>/dev/null || true)"
  RELEASE_RE='^[0-9]+\.[0-9]+\.[0-9]+$'
  if [[ "$OLDEST_SERVED" =~ $RELEASE_RE && "$INSTALLED_NOW" =~ $RELEASE_RE && "$INSTALLED_NOW" != "$OLDEST_SERVED" ]] \
    && [ "$(printf '%s\n%s\n' "$INSTALLED_NOW" "$OLDEST_SERVED" | sort -V | head -1)" = "$INSTALLED_NOW" ]; then
    printf '  \xe2\x9c\x97  %s\n' "Lore adapter $INSTALLED_NOW is older than $OLDEST_SERVED, the oldest release this server serves: run \`npx -y @re-cinq/lore-mcp@latest setup\`, or \`setup --local <checkout>\` from a checkout of Lore."
    FAIL=$((FAIL + 1))
  fi
fi

if [ -n "$LORE_API_URL" ] && [ -n "$LORE_TOKEN" ]; then
  API_STATUS="$(curl -s -o /dev/null -m 10 -w '%{http_code}' -H "Authorization: Bearer $LORE_TOKEN" "${LORE_API_URL%/}/api/agent-stats" 2>/dev/null || true)"
  case "$API_STATUS" in
    2??)
      printf '  \xe2\x9c\x93  %s\n' "Lore API accepts the token ($LORE_API_URL)"
      PASS=$((PASS + 1))
      API_OK=1
      ;;
    401|403)
      printf '  \xe2\x9c\x97  %s\n' "Lore API token rejected (HTTP $API_STATUS)"
      echo "     Fix: sign in again with the lore_sign_in tool of the lore-context MCP server"
      FAIL=$((FAIL + 1))
      ;;
    ""|000)
      printf '  \xe2\x9c\x97  %s\n' "Lore API unreachable at $LORE_API_URL"
      echo "     Check: the URL, your network/VPN, and the lore-api deployment"
      FAIL=$((FAIL + 1))
      ;;
    *)
      printf '  \xe2\x9c\x97  %s\n' "Lore API answered HTTP $API_STATUS at $LORE_API_URL/api/agent-stats"
      echo "     Check: the lore-api deployment (the token was not the reason)"
      FAIL=$((FAIL + 1))
      ;;
  esac
fi

if [ "${API_OK:-0}" = "1" ]; then
  if command -v jq >/dev/null 2>&1; then
    HEALTH="$(curl -sf -m 10 -H "Authorization: Bearer $LORE_TOKEN" "${LORE_API_URL%/}/healthz" 2>/dev/null || true)"
    if ! printf '%s' "$HEALTH" | jq -e 'has("embeddings")' >/dev/null 2>&1; then
      printf '  \xe2\x9c\x97  %s\n' "Embeddings status unavailable (token lacks read scope)"
      echo "     Fix: use a token with read scope"
      FAIL=$((FAIL + 1))
    elif printf '%s' "$HEALTH" | jq -e '.embeddings.configured == false' >/dev/null 2>&1; then
      printf '  \xe2\x97\x8b  %s\n' "Embeddings not configured (search is by keywords; add an embeddings key for search by meaning)"
    elif printf '%s' "$HEALTH" | jq -e '.embeddings.consecutiveFailures == 0' >/dev/null 2>&1; then
      printf '  \xe2\x9c\x93  %s\n' "Embeddings healthy (lore-api can reach Vertex AI)"
      PASS=$((PASS + 1))
    else
      printf '  \xe2\x9c\x97  %s\n' "Embeddings unhealthy (lore-api cannot reach Vertex AI)"
      echo "     Check: kubectl -n lore-api logs deploy/lore-api | grep '\\[embeddings\\]' — a 403 is the pod's Workload Identity"
      FAIL=$((FAIL + 1))
    fi
  else
    printf '  \xe2\x97\x8b  %s\n' "Embeddings check skipped (jq not installed)"
  fi
fi

# Informational: which build of every Lore part runs (GET /api/versions); never a pass or a fail.
if [ "${API_OK:-0}" = "1" ] && command -v jq >/dev/null 2>&1; then
  VERSIONS="$(curl -sf -m 10 -H "Authorization: Bearer $LORE_TOKEN" "${LORE_API_URL%/}/api/versions" 2>/dev/null || true)"
  if [ -n "$VERSIONS" ]; then
    echo ""
    echo "[lore] Versions (latest build: $(printf '%s' "$VERSIONS" | jq -r '.latest.build'))"
    printf '%s' "$VERSIONS" | jq -r '
      (.lore | to_entries[] | "  \(.key): \(.value.build // ("error: " + .value.error))"),
      "  floor: \(.floor.build // ("error: " + .floor.error))",
      (.floor.clusters // [] | .[] | "    cluster \(.id): agent \(.build // "unknown"), subsystem \(.subsystem.version // "unknown")"),
      "  database: \(if .database.error then "error: " + .database.error else "\(.database.migration // "none"), floor \(.database.floorMigration // "none")" end)",
      "  agent image: \(.agentImage // "none")"'
  fi
fi

echo ""
echo "[lore] Results: $PASS passed, $FAIL failed"

if [ "$FAIL" -gt 0 ]; then
  exit 1
fi
exit 0
