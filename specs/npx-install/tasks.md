# Tasks: Install Lore with npx

| Feature | Install Lore with npx |
| ------- | --------------------- |
| Spec    | [spec.md](./spec.md)  |
| Plan    | [plan.md](./plan.md)  |
| Created | 2026-12-02            |

Implementing this checklist replaces the clone-and-build laptop install with one published npm package started through npx.

## Story map

| Story | Spec scenario                                    | Priority |
| ----- | ------------------------------------------------ | -------- |
| US1   | User Story 1 - A developer installs Lore with one command | P1 |
| US2   | User Story 2 - A release publishes the package   | P2       |
| US3   | User Story 3 - Every session runs the newest release | P3   |

**MVP**: Setup, Foundational and US1 deliver an install that works from a packed tarball.

## Phase 1: Setup

- [ ] T001 Add the bundle build: adds `apps/mcp-server/esbuild.mjs` (one ESM file at `apps/mcp-server/dist/index.js`, `lore-shared` and `lore-server-core` bundled, the MCP SDK, zod, yaml and glob external, the Prometheus import of `apps/mcp-server/src/transport/http-transport.ts` external), a `bundle` script in `apps/mcp-server/package.json`, and moves the two workspace libraries to `devDependencies`; the `tsc` build the Dockerfile uses stays as it is (FR-001, FR-007)
- [ ] T002 [P] Make `loadDefaultTemplates` in `libs/server-core/src/work/context/context-assembly.ts` look for a `templates` folder beside the running bundle before the package path, and have the bundle build copy `libs/server-core/templates/*.yaml` to a new folder, `apps/mcp-server/dist/templates/`; test in `libs/server-core/src/work/context/context-assembly.test.ts` (FR-003)

## Phase 2: Foundational *(blocks all stories)*

- [ ] T003 Add a bundle guard test, adds `apps/mcp-server/src/bundle-guard.test.ts`, that runs the build with `metafile: true` and fails when any input comes from the Google Cloud Storage client, the dgraph client, tree-sitter, pg, the floor client or the OpenTelemetry SDK, and passes when `apps/mcp-server/src/transport/tools/spec-trace/shared/local-manifest.ts`'s dynamic import is inside the bundle (FR-002) (depends on T001)
- [ ] T004 Bake `__LORE_VERSION__` and `__LORE_COMMIT__` into the bundle with esbuild `define` and report them from `apps/mcp-server/src/work/versions/versions-api.ts` in place of reading `~/.lore/mcp-build-head`; adds `apps/mcp-server/src/work/versions/versions-api.test.ts` (FR-004) (depends on T001)
- [ ] T005 Complete the manifest for publishing in `apps/mcp-server/package.json` (name, license, `exports`, `bin: lore-mcp`, `engines`, `publishConfig`, `repository.directory`, `files`) and add `apps/mcp-server/scripts/stage-assets.mjs` as `prepack`, copying `.claude/skills/`, the scripts `~/.lore/bin/` receives and the extension's `.vsix` (built with `vsce package` in `apps/vscode-extension`) into `apps/mcp-server/assets/`; adds `apps/mcp-server/src/package-contents.test.ts` asserting `npm pack --dry-run --json` lists them (FR-005) (depends on T002)
- [ ] T006 Add a stdio smoke test, adds `apps/mcp-server/src/npx-smoke.test.ts`, that packs the tarball, starts it with `npx -y --loglevel=error <tarball>` against `fakeLoreApi()` from `apps/mcp-server/src/transport/tools/runs/shared/fake-lore-api.ts`, completes an MCP initialize, lists the tools, gets template-built sections from `lore_assemble_context`, and fails on any stdout line that is not JSON-RPC; run it in `.github/workflows/build-mcp-server.yml` (FR-006) (depends on T003, T004, T005)

## Phase 3: User Story 1 — A developer installs Lore with one command (P1, MVP)

**Independent test**: `setup` from the packed tarball under a temporary `HOME` with a fake `claude`, then an MCP handshake through the registered command.

- [ ] T007 [US1] Dispatch `setup` in `apps/mcp-server/src/index.ts` to a new module, adds `apps/mcp-server/src/setup/setup.ts`: Node and `claude` checks, the API URL from env, git config or the terminal, `~/.lore/bin/` and `~/.claude/skills/` copied from `assets/`, `~/.lore/installed.json` written, `claude mcp add -s user lore-context` with the launcher, `LORE_API_URL` and the absolute `node` and `npx` paths, `~/.lore/agent-id`, the `.vsix`, specify-cli and agentdb; adds `apps/mcp-server/src/setup/setup.test.ts` (FR-008, FR-009, FR-010, FR-012) (depends on T005)
- [ ] T008 [P] [US1] Make `scripts/lore-merge-settings.js` write hooks and the statusline pointing at `~/.lore/bin/` and replace every command under `~/.re-cinq/lore/` with its new path, adding no duplicate; tests in `scripts/lore-merge-settings.test.mjs` (FR-011)
- [ ] T009 [US1] Call the merge from `setup` and prove a second run changes no file and `~/.re-cinq/lore` is untouched, in the new `apps/mcp-server/src/setup/setup.test.ts` (FR-013) (depends on T007, T008)
- [ ] T010 [P] [US1] Add the launcher, adds `scripts/lore-mcp-launcher.sh`: `npx -y --loglevel=error @re-cinq/lore-mcp@latest` with a 5-second registry timeout, `npx --offline` fallback, one retry on `ENOTEMPTY`, exit 1 with a `[lore]` line when nothing can start; adds `scripts/lore-mcp-launcher.test.mjs` with a registry on a closed port (FR-016, FR-017, FR-018)
- [ ] T011 [US1] Add `setup --local <checkout>` registering `node <checkout>/apps/mcp-server/dist/index.js`, in `apps/mcp-server/src/setup/setup.ts` and its test (FR-014) (depends on T009)
- [ ] T012 [US1] Replace `scripts/install.sh` with a shim that runs `npx -y @re-cinq/lore-mcp@latest setup`, and rewrite `scripts/install-contract.test.mjs` to pin the shim; the clone, build, team, settings and skills cases it pins today move to the new `apps/mcp-server/src/setup/setup.test.ts` (FR-015) (depends on T011)
- [ ] T013 [US1] Add the checks to `scripts/lore-doctor.sh`: Node 22, the registered `node` and `npx` paths, `npm config get @re-cinq:registry`, installed version against the adapter's, and the hint that `~/.re-cinq/lore` can be deleted; adds `scripts/lore-doctor.test.mjs`, which runs the doctor under a temporary `HOME` with a fake `npm` and `claude` on the PATH and checks each failure line (FR-026) (depends on T012)
- [ ] T023 [US1] Make `setup` in `apps/mcp-server/src/setup/setup.ts` put the server name before the `-e` flags and, when `claude mcp add` fails, register the entry it found again and exit 1 with one `[lore]` line; test in `apps/mcp-server/src/setup/setup.test.ts` with a fake `claude` whose add fails, for a laptop with a registration and for one with none (FR-032) (depends on T007)

## Phase 4: User Story 2 — A release publishes the package (P2)

**Independent test**: `scripts/ci/stamp-npm-version.test.mjs` and `scripts/ci/mirror-guards.test.mjs`.

- [ ] T014 [P] [US2] Add `scripts/ci/stamp-npm-version.mjs`: stamps the tag into `apps/mcp-server/package.json`, fails on a mismatch, answers `skip` when npm holds the version, and picks `latest` only for the highest version, else `release-X.Y`; adds `scripts/ci/stamp-npm-version.test.mjs` (FR-028)
- [ ] T015 [US2] Add `.github/workflows/npm-publish.yml` on `v*` tags, its job guarded by `vars.LORE_MIRROR == 'true'`, SHA-pinned actions, `persist-credentials: false`, `contents: read` and `id-token: write`, npm 11.5.1 or newer, `npm ci --ignore-scripts`, the stamp, the bundle, the `.vsix`, and `npm publish --provenance --access public --tag <dist-tag>`; add it to the mirror-only list in `scripts/ci/mirror-guards.test.mjs` (FR-027, FR-029) (depends on T014, T006)
- [ ] T016 [P] [US2] Write the amendments to `adrs/ADR-045-npm-package-publishing.md` (one package from a monorepo directory, published from the public mirror's tag) and `adrs/ADR-055-public-mirror-by-fast-forward.md` (the npm bundle is the one artifact built on the public repository, from the commit the private release tagged), each marked as awaiting acceptance (FR-030)

## Phase 5: User Story 3 — Every session runs the newest release (P3)

**Independent test**: refresh unit tests and the version check tests.

- [ ] T017 [US3] Add the refresh, adds `apps/mcp-server/src/work/install/refresh.ts`, called from `apps/mcp-server/src/index.ts` before the stdio transport connects: compare the baked version with `~/.lore/installed.json`, rewrite `~/.lore/bin/` and the owned skills through a temporary name and rename, delete owned skills the release no longer ships, leave others, log overwritten edits to stderr, never fail the start; adds `apps/mcp-server/src/work/install/refresh.test.ts` including two refreshes at once (FR-019, FR-020, FR-021) (depends on T009)
- [ ] T018 [P] [US3] Rewrite `scripts/lore-version-check.mjs` to compare the baked version with npm's newest release (`npm view @re-cinq/lore-mcp version`, 3-second timeout) and print nothing when npm cannot be read; tests in `scripts/lore-version-check.test.mjs` (FR-022) (depends on T004)
- [ ] T019 [US3] Remove `apps/mcp-server/src/transport/tools/update/`, `apps/mcp-server/src/work/update/`, `scripts/lore-update.sh`, the `~/.lore/mcp-build-head` writes and reads, and the `lore_update` exclusion in `apps/mcp-server/src/transport/build-mcp-server.ts` with its test (FR-023) (depends on T018)
- [ ] T020 [US3] Point `scripts/lore-statusline.sh`, `scripts/lore-vscode-install.sh`, `.claude/skills/lore-help/SKILL.md` and `scripts/lore-doctor.sh` at `~/.lore/installed.json` and `~/.lore/bin/`; adds `apps/mcp-server/src/no-checkout-paths.test.ts` failing on any packed file naming `~/.re-cinq/lore` outside `apps/mcp-server/src/setup/` and the doctor hint (FR-024) (depends on T013, T019)
- [ ] T021 [P] [US3] Stop `scripts/lore-gen-constitution.py` defaulting `CONTEXT_PATH` to the checkout, and stop `libs/server-core/src/work/memory/static-graph.ts` reading `graphrag/` from the working directory when `CONTEXT_PATH` is unset; adds `libs/server-core/src/work/memory/static-graph.test.ts` (FR-025)
- [ ] T024 [US3] Name the oldest served adapter release: adds `libs/shared/src/domain/oldest-served-adapter.ts` (the constant and the comparison, `0.0.0-dev` never below) with its test, sets `X-Lore-Oldest-Adapter` on every `/api/*` answer in `apps/lore-api/src/app/build-server.ts`, a 401 included, makes `libs/server-core/src/outbound/proxy.ts` answer every tool with the one line once the header is above the baked version, and adds the same check to `scripts/lore-doctor.sh` with a case in `scripts/lore-doctor.test.mjs` (FR-033, FR-034) (depends on T004, T013)

## Phase 6: Polish

- [ ] T022 Rewrite the install sections of `CLAUDE.md`, `website/src/content/docs/use/connect-claude-code.md`, `apps/mcp-server/README.md` and `scripts/onboarding-templates/AGENTS.md` for `npx`, and set `specs/mcp-self-update/spec.md` to Retired (FR-031) (depends on T015, T020)
