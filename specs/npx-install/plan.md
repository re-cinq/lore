# Implementation Plan: Install Lore with npx

| Feature | Install Lore with npx |
| ------- | --------------------- |
| Branch  | npx-install           |
| Spec    | [spec.md](./spec.md)  |
| Created | 2026-12-02            |

The adapter in `apps/mcp-server` is bundled with esbuild into one file that carries `lore-shared` and `lore-server-core`, packed with the skills, scripts, templates and the VS Code extension, and published from the public mirror on release tags. A `setup` subcommand of the same binary replaces `scripts/install.sh`, a small launcher in `~/.lore/bin/` starts `@latest` with an offline fallback, and the adapter refreshes `~/.lore/bin/` and the skills when its version changes. The gateway image is untouched.

## Technical Context

| Aspect           | Value |
| ---------------- | ----- |
| Language/Runtime | TypeScript ESM on Node 22; bash for the launcher and hooks; GitHub Actions |
| Modules touched  | `apps/mcp-server`, `libs/server-core` (template lookup, static graph), `scripts/`, `.claude/skills/lore-help`, `.github/workflows`, `adrs/` |
| Storage          | No database change. Files on the laptop: `~/.lore/bin/`, `~/.lore/installed.json`, `~/.claude/skills/`, `~/.claude/settings.json` |
| Testing          | vitest in `apps/mcp-server` (workspace-source aliases); `node --test` for `scripts/*.test.mjs` and `scripts/ci/*.test.mjs` |
| Constraints      | stdout is the MCP channel; the bundle must not grow the laptop install with server-only dependencies; no build step on a laptop |

## Constitution Check

| Principle | Verdict | Note |
| --- | --- | --- |
| 1 DX-First Delivery | PASS | One command replaces a clone and a build |
| 2 Zero Stored Credentials | PASS | Trusted publishing over OIDC; the one first-publish token is short-lived and revoked |
| 3 PR Description Quality Gates | PASS | No change |
| 4 Three-Command Developer Interface | PASS | `lore_update` goes; nothing new to remember after `setup` |
| 5 Single Interface (Lore MCP) | PASS | Same MCP server, started differently |
| 6 Distributed Ownership with CI Eval Gates | PASS | Bundle guard, stdio smoke test and stamping tests run in CI |
| 7 Architecture Decisions Are Final | PASS | ADR-045 and ADR-055 are amended, not worked around |
| 8 Schema-Per-Team Isolation | PASS | No data change |
| 9 Intelligent Agents Over Mechanical Scripts | PASS | No change |
| 10 Opt-In Data Collection | PASS | No new collection |
| 11 Intelligent Memory Lifecycle | PASS | `~/.lore/memory/` fallback still reachable offline through the launcher |
| 12 Event-Driven Automation Over Polling | PASS | Publishing runs on the tag push |

## Mechanisms *(mandatory)*

### Trigger wiring

- **Install**: the developer runs `npx -y @re-cinq/lore-mcp@latest setup`. `apps/mcp-server/src/index.ts` dispatches on its first argument: `setup` goes to the new `apps/mcp-server/src/setup/` module, anything else starts the server as today (stdio, or HTTP when `LORE_MCP_HTTP=1`).
- **Registration**: `setup` reads the `lore-context` entry Claude Code holds, removes it, and adds the new one with the server name before the `-e` flags; when the add fails it adds the entry it read again and exits 1 (FR-032).
- **Oldest served release**: lore-api sets `X-Lore-Oldest-Adapter` on every `/api/*` answer from one constant in `libs/shared`; the adapter's API proxy reads it from any answer, a 401 included, and once it is above the baked version every tool answers with the line of FR-033. `0.0.0-dev` is never below it.
- **Session start**: Claude Code runs the registered command, `~/.lore/bin/lore-mcp`. The launcher runs `npx -y --loglevel=error @re-cinq/lore-mcp@latest` under a 5-second registry timeout (`npm_config_fetch_timeout`, `npm_config_fetch_retries=0`), falls back to `npx --offline`, retries once on `ENOTEMPTY`. Before connecting the transport the adapter runs the refresh (new `apps/mcp-server/src/work/install/refresh.ts`), which never blocks the start for longer than its file writes and logs to stderr only.
- **Hooks**: SessionStart runs `node ~/.lore/bin/lore-merge-settings.js` and `node ~/.lore/bin/lore-version-check.mjs`; the statusline runs `~/.lore/bin/lore-statusline.sh`; the Stop hook is unchanged apart from its path.
- **Release**: a `v*` tag pushed to the public repository by the ADR-055 sync starts `.github/workflows/npm-publish.yml`; on the private repository its one job is skipped because the `vars.LORE_MIRROR == 'true'` guard does not hold there.

### Data model

`~/.lore/installed.json`, written by `setup` and the refresh:

```json
{ "version": "2.4.0", "commit": "<sha>", "skills": ["lore-help", "lore-feature"], "bin": ["lore-mcp", "lore-statusline.sh"] }
```

Baked into the bundle by esbuild `define`: `__LORE_VERSION__` (the stamped manifest version) and `__LORE_COMMIT__` (`GITHUB_SHA`). A local build bakes `0.0.0-dev` and the working tree's HEAD, and `setup --local` records them so the refresh does not fight a developer's checkout.

Package layout (`files`):

```text
dist/index.js          bundle (bin: lore-mcp)
dist/templates/*.yaml  copied from libs/server-core/templates
assets/skills/<name>/  copied from .claude/skills/
assets/bin/            lore-mcp (launcher), lore-merge-settings.js, lore-version-check.mjs,
                       lore-statusline.sh, lore-status-cache.sh, lore-doctor.sh
assets/lore-vscode.vsix
```

A `prepack` script (`apps/mcp-server/scripts/stage-assets.mjs`, added) copies the assets; they are not committed.

### Assembly-line graph

N/A: no floor line changes.

### Gating

None per repository. Publishing is gated by the mirror guard, the version check of `scripts/ci/stamp-npm-version.mjs` and npm trusted publishing.

### State/label taxonomy

npm dist-tags: `latest` for the highest released version, `release-X.Y` for a patch on an older line. No GitHub labels.

## Failure Edges & Rollback

- **Bundle breaks at runtime** (a missed dynamic import, a path): caught by the stdio smoke test before merge; a published bad release is rolled back with `npm dist-tag add @re-cinq/lore-mcp@<previous> latest`, and every laptop's next session starts it and refreshes its files back (FR-019 compares for difference, not order).
- **Registry unreachable**: the launcher starts the cached release; with none it exits 1 naming the cause and Claude Code shows the server as failed.
- **Publish fails part-way**: the re-run skips a version npm already holds.
- **Refresh fails** (disk full, permissions): it logs to stderr and the server starts anyway with the files it had.
- **`claude mcp add` fails**: `setup` registers the entry it found again and exits 1 naming the cause, so the laptop keeps the Lore it had.
- **The server stops serving the newest release**: the adapter says so on every tool call and names `setup --local <checkout>`; the next release ends it.
- **Turning it off**: `setup --local <checkout>` registers a checkout build; the old `install.sh` flow is gone, so a full revert means reverting this feature's pull requests.

## Project Structure

```text
specs/npx-install/
├── spec.md
├── plan.md
└── tasks.md
```

Touched or added:

- `apps/mcp-server/package.json`, `apps/mcp-server/esbuild.mjs` (added), `apps/mcp-server/scripts/stage-assets.mjs` (added)
- `apps/mcp-server/src/index.ts`, `apps/mcp-server/src/setup/` (added), `apps/mcp-server/src/work/install/refresh.ts` (added)
- `apps/mcp-server/src/work/versions/versions-api.ts`, `apps/mcp-server/src/transport/build-mcp-server.ts`
- removed: `apps/mcp-server/src/transport/tools/update/`, `apps/mcp-server/src/work/update/`, `scripts/lore-update.sh`
- `libs/server-core/src/work/context/context-assembly.ts`, `libs/server-core/src/work/memory/static-graph.ts`
- `libs/shared/src/domain/oldest-served-adapter.ts` (added), `libs/server-core/src/outbound/proxy.ts`, `apps/lore-api/src/app/build-server.ts`
- `scripts/install.sh`, `scripts/install-contract.test.mjs`, `scripts/lore-mcp-launcher.sh` (added), `scripts/lore-merge-settings.js`, `scripts/lore-version-check.mjs`, `scripts/lore-statusline.sh`, `scripts/lore-vscode-install.sh`, `scripts/lore-doctor.sh`, `scripts/lore-gen-constitution.py`
- `.claude/skills/lore-help/SKILL.md`
- `.github/workflows/build-mcp-server.yml`, `.github/workflows/npm-publish.yml` (added), `scripts/ci/stamp-npm-version.mjs` (added), `scripts/ci/mirror-guards.test.mjs`
- `adrs/ADR-045-npm-package-publishing.md`, `adrs/ADR-055-public-mirror-by-fast-forward.md`
- `CLAUDE.md`, `website/src/content/docs/use/connect-claude-code.md`, `apps/mcp-server/README.md`, `scripts/onboarding-templates/AGENTS.md`, `specs/mcp-self-update/spec.md`
