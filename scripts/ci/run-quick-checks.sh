#!/usr/bin/env bash
# Runs the small pr-checks.yml checks on ONE runner, so the checkout, setup-node
# and `npm ci` (and GitHub's per-job rounding up to a minute) are paid once, not
# nine times. Every check runs even when an earlier one fails, so a red check
# cannot mask another. Expects deps installed and @re-cinq/lore-shared built.
# Exit 0 when all pass, 1 when any failed. Safe to re-run.
# LORE_QUICK_CHECKS_SKIP (space-separated check names) skips those checks; the
# summary counts only the checks that ran.
#
# scripts/check-orphaned-tests.mjs reads the commands below to find each test
# file's runner, so keep them spelled out in full.
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

checks=(
  # Skill-docs guard: a skill without a `## Help` block is invisible in /lore-help.
  "skill-help|bash scripts/check-skill-help.sh"
  # Fails if any *.test.* or *.spec.* file has no CI runner.
  "orphaned-tests|node scripts/check-orphaned-tests.mjs"
  # web-ui hand-mirrors the feature-planning types; fails when shared gains a key it lacks.
  "type-drift|npm run typecheck:drift"
  # The workspace-source utility every vitest config imports (no build needed).
  "vitest-workspace-source|npx vitest run tools/vitest/workspace-source.test.ts"
  # Lints deliberately-wrong fixtures and fails if the findings disappear.
  "eslint-canaries|bash scripts/check-eslint-canaries.sh"
  # The scripts' own tests (find: node 22 resolves a bare directory as a module);
  # includes the spec-parser parity check, which needs compiled shared.
  "scripts|find scripts -name '*.test.mjs' -print0 | xargs -0 node --test && npx tsx --test scripts/dev/*.test.ts"
  # The documentation site's pages made from the guides (website/): its own
  # tests (one `node --test` each, which is how check-orphaned-tests.mjs finds
  # a test's runner), then the pages themselves, which fails on a guide heading the site
  # splits at that was renamed, and on a private name in a public page. Last, the
  # TypeScript examples of the SDK pages, type-checked against the built SDK.
  "docs-site|node --test website/scripts/markdown.test.mjs && node --test website/scripts/pages.test.mjs && node --test website/scripts/pages-links.test.mjs && node --test website/scripts/generate-pages.test.mjs && node --test website/scripts/examples.test.mjs && node --test website/scripts/sdk-reference.test.mjs && node website/scripts/generate-pages.mjs && node website/scripts/check-examples.mjs"
  # VS Code extension; resolves @re-cinq/lore-shared from the built package.
  "lore-vscode|npm test -w lore-vscode"
  # server-core imports compiled @re-cinq/lore-shared.
  "server-core|npm test -w @re-cinq/lore-server-core"
  # The assembly-lines kernel imports compiled @re-cinq/lore-shared via subpaths.
  "assembly-lines|npm run test:coverage -w @re-cinq/lore-assembly-lines"
)

failed=()
skipped=()

for check in "${checks[@]}"; do
  name="${check%%|*}"
  command="${check#*|}"

  if [[ " ${LORE_QUICK_CHECKS_SKIP:-} " == *" ${name} "* ]]; then
    echo "[lore] ${name}: skipped on a draft"
    skipped+=("$name")
    continue
  fi

  echo "::group::${name}"
  echo "[lore] ${name}: ${command}"

  if bash -c "$command"; then
    echo "[lore] ${name}: passed"
  else
    echo "[lore] ${name}: FAILED"
    failed+=("$name")
  fi
  echo "::endgroup::"

  if [[ " ${failed[*]:-} " == *" ${name} "* ]]; then
    echo "::error::quick check failed: ${name}"
  fi
done

ran=$((${#checks[@]} - ${#skipped[@]}))
echo "[lore] quick checks: $((ran - ${#failed[@]}))/${ran} passed"

if ((${#failed[@]} > 0)); then
  echo "[lore] failed: ${failed[*]}"
  exit 1
fi
