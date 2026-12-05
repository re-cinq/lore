# Feature Specification: Install Lore with npx

| Feature    | Install Lore with npx |
| ---------- | --------------------- |
| Branch     | npx-install           |
| Status     | In Progress           |
| Created    | 2026-12-02            |
| Owner      | Platform Engineering  |
| Supersedes | [specs/mcp-self-update](../mcp-self-update/spec.md) |

Lore's laptop install becomes one command, `npx -y @re-cinq/lore-mcp@latest setup`, which this feature adds: the MCP adapter ships as one bundled npm package that carries its skills, hooks and statusline, and nothing is cloned.

## Problem Statement

Installing Lore today clones `git@github.com:re-cinq/lore.git` into `~/.re-cinq/lore` and builds three workspaces there (`scripts/install.sh`). The clone needs a GitHub SSH key, so a person outside the org cannot run it, and it takes minutes. Everything the laptop runs reads from that checkout: Claude Code starts `node ~/.re-cinq/lore/apps/mcp-server/dist/index.js`, the hooks and the statusline run scripts from it, the skills are copied from it, `lore_update` and `scripts/lore-update.sh` pull and rebuild it, `lore-doctor`, `/lore-help` and the VS Code extension read it. The adapter imports `@re-cinq/lore-shared` and `@re-cinq/lore-server-core`, which are private workspaces that pull the Google Cloud Storage client, dgraph, tree-sitter and the floor client, so the package cannot simply be published as it is.

Decisions taken on 2026-12-02: the package replaces the whole install; it is one package with both libraries bundled in; it publishes on `vX.Y.Z` release tags only, from a job on the public mirror with provenance and npm trusted publishing; Claude Code starts `@latest`; the release tag and commit are baked into the bundle; `setup` moves an old install over and leaves `~/.re-cinq/lore` in place; the VS Code extension, specify-cli and agentdb stay part of the install.

## User Scenarios *(mandatory)*

### User Story 1 - A developer installs Lore with one command (Priority: P1)

A developer with Node 22 and Claude Code runs `npx -y @re-cinq/lore-mcp@latest setup`, gives the Lore API URL, and opens Claude Code in any repository with Lore connected. A developer who installed from the clone runs the same command and moves over.

**Why this priority**: it is the feature; without it nothing else matters.

**Independent Test**: build the package tarball, run `setup` from it under a temporary `HOME` with a fake `claude` on the PATH, then start the registered command and complete an MCP handshake.

**Acceptance Scenarios**:

1. **Given** a laptop with no Lore, **When** the developer runs `setup` and gives the API URL, **Then** `lore-context` is registered at user scope, the hooks, statusline and skills are in place, and Claude Code starts the server.
2. **Given** a laptop installed from the clone, **When** the developer runs `setup`, **Then** every hook that pointed into `~/.re-cinq/lore` points at the new location, no hook is listed twice, and `~/.re-cinq/lore` is untouched.
3. **Given** a laptop where Claude Code is started from the desktop app without nvm on its PATH, **When** Claude Code starts the server, **Then** it finds the Node that `setup` ran under.
4. **Given** a laptop with `lore-context` registered, **When** `claude mcp add` fails during `setup`, **Then** `lore-context` is registered as it was before and `setup` exits 1 naming the cause.

### User Story 2 - A release publishes the package (Priority: P2)

A release tag on `main` publishes the package to npm, with provenance, from the public repository, with no token stored anywhere.

**Why this priority**: until a release publishes it, developers can only install from a tarball.

**Independent Test**: run the stamping and dist-tag script against tags and an npm registry answer, and the mirror guard test against the workflow.

**Acceptance Scenarios**:

1. **Given** the tag `v2.4.0` on the public repository, **When** the publish workflow runs, **Then** npm holds `@re-cinq/lore-mcp@2.4.0` under the `latest` dist-tag with a provenance statement.
2. **Given** a re-run after `2.4.0` was already published, **When** the workflow runs again, **Then** it skips the publish and passes.
3. **Given** the same tag on the private repository, **When** its workflows run, **Then** no job publishes.

### User Story 3 - Every session runs the newest release (Priority: P3)

Each Claude Code session starts the newest published release; the skills, hooks and statusline follow the adapter's version without the developer doing anything; the developer is told only when the laptop really is behind.

**Why this priority**: it replaces `lore_update`, which this feature deletes.

**Independent Test**: start the adapter with a baked version different from the recorded one and check the files it rewrites; run the version check against npm answers.

**Acceptance Scenarios**:

1. **Given** a laptop set up with release 2.3.0, **When** 2.4.0 is published and a session starts, **Then** the server is 2.4.0 and the skills and hooks are those of 2.4.0.
2. **Given** a laptop with no network, **When** a session starts, **Then** the last cached release starts. ([validated by starts the cached release with npx --offline when the registry fails with ETIMEDOUT, ECONNREFUSED or ENOTFOUND @85c47304](../../scripts/lore-mcp-launcher.test.mjs#L81))
3. **Given** a server that no longer serves release 2.3.0, **When** a session on 2.3.0 calls a tool, **Then** the tool answers with one line naming 2.3.0, the oldest release the server serves, and how to get a newer adapter.

### Edge Cases

- The registry does not answer (offline, a proxy blocking npmjs.org, an npm outage): the cached release starts; with no cached release the launcher exits 1 naming the cause. ([validated by starts the cached release with npx --offline when the registry fails with ETIMEDOUT, ECONNREFUSED or ENOTFOUND @85c47304](../../scripts/lore-mcp-launcher.test.mjs#L81), [validated by exits 1 with one [lore] line naming ETIMEDOUT and ENOTCACHED when the registry is silent and nothing is cached](../../scripts/lore-mcp-launcher.test.mjs#L92))
- Two sessions start at once and both resolve the package: both start. ([validated by tries @latest once more when npx fails with ENOTEMPTY, and starts @2ef3a2a2](../../scripts/lore-mcp-launcher.test.mjs#L102))
- A hook runs while the adapter rewrites `~/.lore/bin/`: it reads a whole file, old or new.
- A release is rolled back on npm: the next session rewrites the files back to the older release.
- A user's `.npmrc` sends the `@re-cinq` scope to a private registry: `lore-doctor` names it.
- A skill a release no longer ships: it is removed; a skill Lore never installed is never touched.
- A patch release on an older line: it does not become `latest`.
- npx writes install progress while the server starts: nothing but JSON-RPC reaches stdout.
- A person works on Lore itself: `setup --local` runs the server from their checkout.
- `claude mcp add` fails after `setup` removed the old registration: `setup` puts the old registration back.
- The server runs a commit of `main` that no longer serves the newest release: every tool says so, and `setup --local` is the way out until the next release.
- A checkout build, which bakes `0.0.0-dev`, meets a server that names an oldest served release: it is never refused as too old.

## Requirements *(mandatory)*

### Functional Requirements

#### The package

- **FR-001**: `apps/mcp-server` MUST add a bundle build (esbuild, already used by `apps/vscode-extension`) that writes one ESM file, `apps/mcp-server/dist/index.js`, holding `@re-cinq/lore-shared` and `@re-cinq/lore-server-core`; the MCP SDK, zod, yaml and glob stay runtime dependencies, and the two workspace libraries move to `devDependencies` so the published manifest names no unpublished package. ([validated by answers an MCP initialize as @re-cinq/lore-mcp when node runs the one file as an ES module @e55d1b29](../../apps/mcp-server/src/bundle-build.test.ts#L150), [validated by holds the source of lore-shared and lore-server-core @87d8656f](../../apps/mcp-server/src/bundle-build.test.ts#L159), [validated by holds no built file of a workspace library @d44e33d0](../../apps/mcp-server/src/bundle-build.test.ts#L168), [validated by leaves the MCP SDK, zod, yaml and glob outside the file @b8439f60](../../apps/mcp-server/src/bundle-build.test.ts#L174), [validated by imports no workspace library but the gateway's Prometheus module @b9836a91](../../apps/mcp-server/src/bundle-build.test.ts#L189), [validated by writes index.js and templates alone when it is given no metafile path @99f5297a](../../apps/mcp-server/src/bundle-build.test.ts#L195), [validated by exits 1 and writes nothing when it is given no output path @e6cbe3f9](../../apps/mcp-server/src/bundle-build.test.ts#L209), [validated by keeps the gateway's import of the Prometheus module as an import @b0dd4b72](../../apps/mcp-server/src/bundle-build.test.ts#L218), [validated by names the MCP SDK, glob, yaml and zod as its only dependencies @9dbe7414](../../apps/mcp-server/src/bundle-build.test.ts#L226), [validated by names lore-shared and lore-server-core as devDependencies @724f7339](../../apps/mcp-server/src/bundle-build.test.ts#L232), [validated by bundles to dist/index.js with esbuild.mjs and keeps tsc as build @7c9eb234](../../apps/mcp-server/src/bundle-build.test.ts#L239))
- **FR-002**: The bundle MUST hold none of the Google Cloud Storage client, the dgraph client, tree-sitter, pg, the floor client or the OpenTelemetry SDK; a new test reads esbuild's metafile and fails on any of them. The gateway-only Prometheus import in `apps/mcp-server/src/transport/http-transport.ts` stays out of the bundle, and the dynamic import in `apps/mcp-server/src/transport/tools/spec-trace/shared/local-manifest.ts` is inside it. The same test holds the bundle to the packages it has today (`@opentelemetry/api`, and `@hapi/boom` with `@hapi/hoek` through the gateway's bearer check), so a package that arrives is a change someone made on purpose, and it fails when the `@re-cinq/lore-shared` barrel is inside, since the barrel loads every server-only package at once. ([validated by names pg, dgraph-js-http, web-tree-sitter, the floor client, the storage client and the OpenTelemetry SDK when an input comes from each @5d44ce8d](../../apps/mcp-server/src/bundle-guard.test.ts#L36), [validated by names nothing for @opentelemetry/api, pg-like names such as pgpass, and the adapter's own files @e8036ab9](../../apps/mcp-server/src/bundle-guard.test.ts#L56), [validated by holds no file of pg, the dgraph client, tree-sitter, the floor client, the storage client or the OpenTelemetry SDK @4b261b7a](../../apps/mcp-server/src/bundle-guard.test.ts#L86), [validated by holds @hapi/boom, @hapi/hoek and @opentelemetry/api and no other package @069a050f](../../apps/mcp-server/src/bundle-guard.test.ts#L90), [validated by holds neither the lore-shared barrel nor the gateway's Prometheus module @f601ee3b](../../apps/mcp-server/src/bundle-guard.test.ts#L98), [validated by holds spec-trace-tools.ts, which local-manifest.ts imports dynamically @5d946116](../../apps/mcp-server/src/bundle-guard.test.ts#L108))
- **FR-003**: `loadDefaultTemplates` in `libs/server-core/src/work/context/context-assembly.ts` MUST find the context templates from the bundle, which ships them as `dist/templates/*.yaml`, as well as from source and from `libs/server-core/dist`; a rebuild leaves no template of an earlier build in that folder, and the loader reports what it loaded on stderr, for every caller, because the adapter's stdout is its MCP channel. ([validated by answers dist/templates for a bundle at dist/index.js with a templates folder beside it @6f72fa48](../../libs/server-core/src/work/context/default-templates.test.ts#L22), [validated by answers libs/server-core/templates from src/work/context @a4acbada](../../libs/server-core/src/work/context/default-templates.test.ts#L30), [validated by answers libs/server-core/templates from dist/work/context @e5997d12](../../libs/server-core/src/work/context/default-templates.test.ts#L38), [validated by prefers the folder beside the module when the package's folder exists too @e7b727db](../../libs/server-core/src/work/context/default-templates.test.ts#L46), [validated by answers the package's folder, three levels up, when no templates folder exists anywhere @d4a4993e](../../libs/server-core/src/work/context/default-templates.test.ts#L54), [validated by loads default, implementation, research and review from the source tree @eb781863](../../libs/server-core/src/work/context/default-templates.test.ts#L64), [validated by writes index.js and a templates folder, and no other file @2582b7c8](../../apps/mcp-server/src/bundle-build.test.ts#L97), [validated by copies default, implementation, research and review to templates, byte for byte @9234d726](../../apps/mcp-server/src/bundle-build.test.ts#L101), [validated by removes a template a previous build left behind @fef86d27](../../apps/mcp-server/src/bundle-build.test.ts#L121), [validated by loads the 4 templates beside it at start and says so on stderr, never on stdout @6fa34023](../../apps/mcp-server/src/bundle-build.test.ts#L140))
- **FR-004**: The bundle MUST carry the release version and commit it was built from, and `lore_versions` (`apps/mcp-server/src/work/versions/versions-api.ts`) MUST report them for the laptop adapter in place of the `~/.lore/mcp-build-head` marker.
- **FR-005**: The package manifest MUST follow ADR-045 (`@re-cinq/lore-mcp`, Apache-2.0, ESM, an `exports` map, `publishConfig.access: public`, `repository.directory: apps/mcp-server`) and add `bin: { "lore-mcp": "dist/index.js" }`, `engines.node: ">=22"` and a `files` list holding the bundle, the templates, the platform skills from `.claude/skills/`, the hook and statusline scripts and the VS Code extension's `.vsix`.
- **FR-006**: Run with no subcommand the binary MUST be the stdio MCP server, writing nothing to stdout but JSON-RPC; a new smoke test in `.github/workflows/build-mcp-server.yml` packs the tarball, starts it with `npx -y --loglevel=error <tarball>` against a fake lore-api, completes an MCP initialize, lists the tools, and gets a templated answer from `lore_assemble_context`.
- **FR-007**: The gateway image built by `apps/mcp-server/Dockerfile` MUST keep building from source and serving as it does today. ([validated by builds the adapter with the tsc build and never with the bundle @c8cdd2b4](../../apps/mcp-server/src/bundle-build.test.ts#L250), [validated by installs the workspace libraries the adapter now names as devDependencies @1fa88750](../../apps/mcp-server/src/bundle-build.test.ts#L257), [validated by answers /healthz without touching /mcp or /skills routing @2c5ed90f](../../apps/mcp-server/src/transport/http-transport.test.ts#L61), [validated by 401s an /mcp request missing the configured bearer token @7c902caa](../../apps/mcp-server/src/transport/http-transport.test.ts#L129))

#### Setup

- **FR-008**: `lore-mcp setup` MUST check Node 22 or newer and `claude` on the PATH, read the API URL from `LORE_API_URL` or `git config --global lore.api-url`, ask for it on the terminal when neither holds one, and store it in git config, as `scripts/install.sh` does.
- **FR-009**: `setup` MUST copy the hook and statusline scripts to `~/.lore/bin/` and the skills to `~/.claude/skills/`, and write `~/.lore/installed.json` with the version it installed and the names of the skills it owns.
- **FR-010**: `setup` MUST register `lore-context` with `claude mcp add -s user`, pointing at the launcher `~/.lore/bin/lore-mcp` with `LORE_API_URL` and the absolute paths of the `node` and `npx` it ran under, and without `CONTEXT_PATH`.
- **FR-011**: `setup` MUST merge the hooks and statusline into `~/.claude/settings.json` through `scripts/lore-merge-settings.js`, which replaces every Lore command an older install left under `~/.re-cinq/lore/` with its `~/.lore/bin/` equivalent rather than adding one beside it.
- **FR-012**: `setup` MUST install the extension's `.vsix` with `code --install-extension` when an editor CLI is on the PATH, install specify-cli and agentdb as `scripts/install.sh` does, and write `~/.lore/agent-id` when there is none.
- **FR-013**: A second run of `setup` MUST leave the same files and one copy of each hook, and no run MUST delete `~/.re-cinq/lore`.
- **FR-014**: `setup --local <checkout>` MUST register `node <checkout>/apps/mcp-server/dist/index.js` in place of the launcher.
- **FR-015**: `scripts/install.sh` MUST run `npx -y @re-cinq/lore-mcp@latest setup` and nothing else of the old install, and `scripts/install-contract.test.mjs` pins that in place of the clone and build it pins today.
- **FR-032**: `setup` MUST put the server name before the `-e` flags of `claude mcp add`, which reads every argument after `-e` as a variable, and when the add fails MUST register `lore-context` again as it found it and exit 1 with one `[lore]` line naming the cause, so that no run of `setup` leaves Lore registered nowhere.

#### Starting the server

- **FR-016**: The launcher `~/.lore/bin/lore-mcp`, which this feature adds as `scripts/lore-mcp-launcher.sh`, MUST run `npx -y --loglevel=error @re-cinq/lore-mcp@latest`, and when npm fails before the adapter starts (the registry does not answer within 5 seconds, or any other npm error) run the cached release with `npx --offline`; an adapter that started and then exited is not started again. It runs the `npx` that `LORE_NPX` names, with the folder of `LORE_NODE` first on its `PATH`, the two paths `setup` registers, and the `npx` on its own `PATH` when they are not set; the adapter gets the launcher's stdin and stdout, its stderr is passed on, and it is stopped when the launcher is. ([validated by starts @re-cinq/lore-mcp@latest with npx -y --loglevel=error, a 5000 ms fetch timeout and 0 retries @0cac6fc8](../../scripts/lore-mcp-launcher.test.mjs#L66), [validated by hands the adapter its stdin, and passes on its stdout, stderr and exit 0 @e0dcb86b](../../scripts/lore-mcp-launcher.test.mjs#L73), [validated by starts the cached release with npx --offline when the registry fails with ETIMEDOUT, ECONNREFUSED or ENOTFOUND @85c47304](../../scripts/lore-mcp-launcher.test.mjs#L81), [validated by starts the cached release when npm fails with EACCES, which is no registry error @5020ff27](../../scripts/lore-mcp-launcher.test.mjs#L144), [validated by puts the folder of LORE_NODE first on the PATH npx runs with @5913760c](../../scripts/lore-mcp-launcher.test.mjs#L190), [validated by runs the npx on the PATH when LORE_NPX is not set @a06cc89d](../../scripts/lore-mcp-launcher.test.mjs#L200), [validated by stops the adapter when the launcher is sent SIGTERM @cd674228](../../scripts/lore-mcp-launcher.test.mjs#L212), [validated by exits 3 with the adapter's stderr and starts nothing again when the adapter itself exits 3 @d7836912](../../scripts/lore-mcp-launcher.test.mjs#L128), [validated by starts nothing again when the adapter's own exit is reported as npm error code 3 @ef042126](../../scripts/lore-mcp-launcher.test.mjs#L136), [validated by passes on all 300 lines an adapter writes to stderr, in order @b3d6edc9](../../scripts/lore-mcp-launcher.test.mjs#L152))
- **FR-017**: With no cached release and no registry the launcher MUST exit 1 with one `[lore]` line on stderr naming the cause, and likewise when there is no `npx` at the path it was given or no temporary folder can be made. ([validated by exits 1 with one [lore] line naming ETIMEDOUT and ENOTCACHED when the registry is silent and nothing is cached](../../scripts/lore-mcp-launcher.test.mjs#L92), [validated by exits 1 with one [lore] line when the real npx meets a registry on a closed port and an empty cache](../../scripts/lore-mcp-launcher.test.mjs#L227), [validated by exits 1 naming ENOTEMPTY when two tries and the cached release all fail @76976cfa](../../scripts/lore-mcp-launcher.test.mjs#L117), [validated by exits 1 with one [lore] line naming the path when LORE_NPX points at no file, and runs nothing](../../scripts/lore-mcp-launcher.test.mjs#L162), [validated by exits 1 with a [lore] line and runs nothing when no temporary folder can be made](../../scripts/lore-mcp-launcher.test.mjs#L180))
- **FR-018**: When npx fails with `ENOTEMPTY` because another session is installing the same package, the launcher MUST retry once. ([validated by tries @latest once more when npx fails with ENOTEMPTY, and starts @2ef3a2a2](../../scripts/lore-mcp-launcher.test.mjs#L102), [validated by starts the cached release after a second ENOTEMPTY, with no third try of @latest @b5ebf76c](../../scripts/lore-mcp-launcher.test.mjs#L110))

#### Following releases

- **FR-019**: At start the adapter MUST compare its baked version with `~/.lore/installed.json` and, when they differ in either direction, rewrite `~/.lore/bin/` and its skills from the package and record the new version.
- **FR-020**: Every file the refresh writes MUST be written under a temporary name and renamed into place, so a reader sees a whole file and two refreshes at once leave whole files.
- **FR-021**: The refresh MUST delete a skill listed in `installed.json` that the new release no longer ships, MUST NOT touch a skill `installed.json` does not list, and MUST log each Lore skill it overwrote that had been edited.
- **FR-022**: `scripts/lore-version-check.mjs`, run by the SessionStart hook, MUST print a behind line only when npm's newest release is above the baked version, and print nothing when npm cannot be read; it no longer compares with lore-api's `latest.build`, which on the internal cluster is a commit of `main` and never a release.
- **FR-023**: `lore_update` (`apps/mcp-server/src/transport/tools/update/`), `apps/mcp-server/src/work/update/`, `scripts/lore-update.sh` and the `~/.lore/mcp-build-head` marker MUST be removed, with the gateway-mode exclusion of `lore_update` in `apps/mcp-server/src/transport/build-mcp-server.ts`.
- **FR-024**: `scripts/lore-statusline.sh`, `scripts/lore-vscode-install.sh`, `.claude/skills/lore-help/SKILL.md` and `scripts/lore-doctor.sh` MUST read `~/.lore/installed.json` and `~/.lore/bin/` in place of the checkout, and no file in the package MUST name `~/.re-cinq/lore` except `setup`'s migration and the doctor's hint that it can be deleted.
- **FR-025**: `scripts/lore-gen-constitution.py` MUST stop defaulting `CONTEXT_PATH` to the checkout, and `libs/server-core/src/work/memory/static-graph.ts` MUST NOT read `graphrag/` from the working directory when `CONTEXT_PATH` is unset.
- **FR-033**: lore-api MUST name the oldest adapter release it still serves in an `X-Lore-Oldest-Adapter` header on every `/api/*` answer, a 401 included, from one constant in `libs/shared` that the pull request ending support for a release raises; an adapter whose baked version is below it MUST answer every tool call with one line naming its own version, that release, and the way to a newer adapter (`setup --local <checkout>` or the next release) in place of the API's error, and an adapter that bakes `0.0.0-dev` MUST never be judged too old.

#### lore-doctor

- **FR-026**: `scripts/lore-doctor.sh` MUST check Node 22 or newer, that the registered `node` and `npx` paths exist, that `npm config get @re-cinq:registry` is unset or npmjs.org, and that the installed version matches the adapter's, and MUST say an old `~/.re-cinq/lore` can be deleted.
- **FR-034**: `scripts/lore-doctor.sh` MUST read `X-Lore-Oldest-Adapter` from lore-api and fail with the line of FR-033 when the installed version is below it.

#### Publishing

- **FR-027**: A new workflow, `.github/workflows/npm-publish.yml`, MUST publish the package on `v*` tags, with every job guarded by `vars.LORE_MIRROR == 'true'` as `.github/workflows/docs.yml` is, and `scripts/ci/mirror-guards.test.mjs` MUST hold it to that guard through its exemption list.
- **FR-028**: A new script, `scripts/ci/stamp-npm-version.mjs`, MUST write the tag's version into the package manifest before the build, fail when the stamped version and the tag differ, answer "skip" when npm already holds the version, and name `latest` as the dist-tag only when the version is the highest released one, otherwise `release-X.Y`. ([validated by reads 2.3.1 from the tag v2.3.1 @942ee655](../../scripts/ci/stamp-npm-version.test.mjs#L26), [validated by names latest for 2.3.1 over 2.3.0 and 2.2.9, for a first release, and for a version npm already holds as its highest @1468283b](../../scripts/ci/stamp-npm-version.test.mjs#L38), [validated by names release-2.2 for 2.2.10 while 2.3.0 is out, and release-1.9 while 2.0.0 is @99a7e9d5](../../scripts/ci/stamp-npm-version.test.mjs#L50), [validated by reads npm's answer as a list or one version as a string, dropping prereleases, and its 404 as a package never published @cc83f3f5](../../scripts/ci/stamp-npm-version.test.mjs#L57), [validated by stamps 2.3.1 over 0.0.0 and keeps every other byte of the manifest @f13fe826](../../scripts/ci/stamp-npm-version.test.mjs#L102), [validated by names the package, its version and the tag when the manifest is at 0.0.0 and the tag is v2.3.1, and nothing when they agree @4fcc537a](../../scripts/ci/stamp-npm-version.test.mjs#L106), [validated by stamp writes 2.3.1 into package.json and prints skip=false and dist_tag=latest when npm holds 2.3.0 @12b060d8](../../scripts/ci/stamp-npm-version.test.mjs#L116), [validated by stamp prints skip=true when npm already holds 2.3.1, and latest for a package npm answers 404 for @adb5877a](../../scripts/ci/stamp-npm-version.test.mjs#L130), [validated by stamp leaves the manifest alone for a tag that is no release @b5960895](../../scripts/ci/stamp-npm-version.test.mjs#L146), [validated by check passes a manifest stamped from the tag and fails one that is not @809b90c5](../../scripts/ci/stamp-npm-version.test.mjs#L158), [validated by refuses a command it does not have @de4cc6a0](../../scripts/ci/stamp-npm-version.test.mjs#L172), [validated by stamp leaves the manifest alone when npm's answer is an error other than its 404, or is missing @590fd249](../../scripts/ci/stamp-npm-version.test.mjs#L82), [validated by run as a command, prints the refusal after [lore] on stderr and exits 1; a check that passes exits 0](../../scripts/ci/stamp-npm-version.test.mjs#L178), [validated by stamps the version, builds, checks the manifest against the tag and only then publishes @c48063c7](../../scripts/ci/npm-publish-workflow.test.mjs#L32))
- **FR-029**: The workflow MUST run `npm ci --ignore-scripts`, build the bundle and the `.vsix`, and run `npm publish --provenance --access public` over OIDC with no `NPM_TOKEN`; its actions are pinned by SHA, checkout carries `persist-credentials: false`, and its permissions are `contents: read` and `id-token: write`.
- **FR-030**: ADR-045 MUST carry an amendment allowing Lore's two packages, `@re-cinq/lore-mcp` and `@re-cinq/lore-sdk`, each published from its monorepo directory on the release tag by a workflow that runs on the public mirror only, and ADR-055 one naming the npm packages as the only release artifacts built on the public repository, from the commit the private release tagged. ([validated by ADR-055 names @re-cinq/lore-mcp and @re-cinq/lore-sdk as the only release artifacts built on the public repository @15dc72fd](../../scripts/ci/adr-amendments.test.mjs#L16), [validated by ADR-055 builds the npm packages from the v* tag, the commit the private release tagged @33907a0f](../../scripts/ci/adr-amendments.test.mjs#L22), [validated by ADR-055 keeps images and charts built on the private repository @b438c77a](../../scripts/ci/adr-amendments.test.mjs#L29), [validated by ADR-055 says npm-publish.yml publishes @re-cinq/lore-sdk and that the job for @re-cinq/lore-mcp comes with specs/npx-install @a9f5688b](../../scripts/ci/adr-amendments.test.mjs#L36), [validated by ADR-055's npm amendment awaits acceptance @37406e6e](../../scripts/ci/adr-amendments.test.mjs#L43), [validated by ADR-045 allows @re-cinq/lore-mcp and @re-cinq/lore-sdk from the Lore monorepo, published from the public mirror's tag @69185122](../../scripts/ci/adr-amendments.test.mjs#L47))

#### Documentation

- **FR-031**: `CLAUDE.md` (Developer Setup, Running Locally), `docs/using-lore/developer.md`, `apps/mcp-server/README.md` and `scripts/onboarding-templates/AGENTS.md` MUST describe `npx` and no longer the clone, and `specs/mcp-self-update/spec.md` MUST read Retired.

## Success Criteria *(mandatory)*

- **SC-001**: A developer with Node 22 and Claude Code goes from no Lore to `lore-context` connected in one command, with no git clone and no build on the laptop.
- **SC-002**: No laptop install reads `~/.re-cinq/lore` once `setup` has run.
- **SC-003**: Every release tag after the first publish puts the same version on npm with provenance, with no token stored in either repository.

## Assumptions

- A person does the first publish of `@re-cinq/lore-mcp` once with a short-lived npm token, registers the public mirror's publish workflow as its trusted publisher on npmjs.com, and revokes the token, as ADR-045 describes; the npm `@re-cinq` organisation already exists, since `@re-cinq/floor-client` is published there.
- A person accepts the ADR-045 and ADR-055 amendments.
- After the first publish a person checks once, on a laptop where Claude Code starts from the desktop app, that `/mcp` shows `lore-context` connected and `/lore-help` lists the skills.
- Windows stays unsupported, as today: the hooks are bash.
- Until a `next` channel exists, an adapter one release behind must keep working against the API of `main`, which the internal cluster runs; a pull request that ends that for a release raises the constant of FR-033, so the adapter names the cause.
- The VS Code extension ships in the tarball, not on a marketplace.

## Open Questions

- **A channel for internal developers** — Choices: release tags only (decided for now), or also publish every merge to `main` under a `next` dist-tag. Open because ADR-045 leaves dist-tags out of scope and release-only means internal developers run a release-old adapter against `main`'s API.
