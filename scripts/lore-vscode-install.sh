#!/usr/bin/env bash
#
# lore-vscode-install.sh — install the Lore VS Code extension into every editor
# CLI found on PATH.
#
# By default installs ~/.lore/bin/lore-vscode.vsix (put there by
# `npx -y @re-cinq/lore-mcp@latest setup`) and records the installed.json
# commit it was installed from. Set LORE_DIR to build from a checkout instead
# (development).
#
# Idempotent: skips the install when ~/.lore/installed.json is unchanged since
# the last install and the editor still lists the extension.
# Opt out with LORE_SKIP_VSCODE=1.

set -uo pipefail

say() { echo "[lore] $*"; }

LORE_DIR="${LORE_DIR:-}"
LORE_HOME="$HOME/.lore"
MARKER="$HOME/.lore/vscode-build-head"
EXTENSION_ID="re-cinq.lore-vscode"
if [[ -n "$LORE_DIR" ]]; then
  EXTENSION_DIR="$LORE_DIR/apps/vscode-extension"
else
  EXTENSION_DIR="$LORE_HOME/bin"
fi

if [[ "${LORE_SKIP_VSCODE:-}" == "1" ]]; then
  say "vscode: skipped (LORE_SKIP_VSCODE=1)"
  exit 0
fi

editors=()
for cli in code code-insiders cursor codium; do
  command -v "$cli" >/dev/null 2>&1 && editors+=("$cli")
done

if [[ ${#editors[@]} -eq 0 ]]; then
  say "vscode: no editor CLI (code, code-insiders, cursor, codium) on PATH — skipping the extension"
  exit 0
fi

if [[ -n "$LORE_DIR" ]]; then
  source_head="$(git -C "$LORE_DIR" log -1 --format=%H -- apps/vscode-extension libs/shared/src 2>/dev/null)"
else
  if [[ ! -f "$EXTENSION_DIR/lore-vscode.vsix" ]]; then
    say "vscode: $EXTENSION_DIR/lore-vscode.vsix not found — run: npx -y @re-cinq/lore-mcp@latest setup"
    exit 0
  fi
  source_head="$(cksum "$LORE_HOME/installed.json" "$EXTENSION_DIR/lore-vscode.vsix" 2>/dev/null | tr -s ' ' '-' | tr '\n' '-')"
fi
installed_head="$(cat "$MARKER" 2>/dev/null || true)"

missing=()
for cli in "${editors[@]}"; do
  "$cli" --list-extensions 2>/dev/null | grep -qix "$EXTENSION_ID" || missing+=("$cli")
done

if [[ -n "$source_head" && "$source_head" == "$installed_head" && ${#missing[@]} -eq 0 ]]; then
  say "vscode: extension up to date (${source_head:0:8})"
  exit 0
fi

if [[ -n "$LORE_DIR" ]]; then
  say "vscode: building the Lore extension ..."
  cd "$LORE_DIR" || exit 1
  npm run build -w lore-vscode >/dev/null 2>&1 || { say "vscode: build failed (npm run build -w lore-vscode)"; exit 1; }
  npm run package -w lore-vscode >/dev/null 2>&1 || { say "vscode: packaging failed (npm run package -w lore-vscode)"; exit 1; }
fi

for cli in "${editors[@]}"; do
  if "$cli" --install-extension "$EXTENSION_DIR/lore-vscode.vsix" --force >/dev/null 2>&1; then
    say "vscode: installed into $cli — reload the window to load it"
  else
    say "vscode: install into $cli failed"
    exit 1
  fi
done

mkdir -p "$(dirname "$MARKER")"
echo "$source_head" > "$MARKER"
