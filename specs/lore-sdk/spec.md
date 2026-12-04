# Feature Specification: Lore SDK on npm

| Feature | Lore SDK on npm |
| ------- | --------------- |
| Branch  | lore-sdk-spec   |
| Status  | Draft           |
| Created | 2026-12-04      |
| Owner   | Platform Engineering |

People outside Lore's code build on Lore with one published package, `@re-cinq/lore-sdk`. It is a typed client for lore-api, plus the helpers a custom station needs, plus a local stand-in for Lore, so that a station can be written and run on a laptop with floor studio before it is deployed.

## Problem Statement

Story #3909 put every repository read behind `Project` (`libs/shared/src/outbound/project/lib/project.ts`). That gives Lore a clean internal API, but none of it can be published as it is:

- `Project` is a server composition root. `createProject` (`libs/shared/src/outbound/project/lib/project-factory.ts`) needs a Postgres pool, and most of its ports are Postgres, the GitHub App or the floor. Only six ports have HTTP adapters, wired by `createStationProject` (`libs/shared/src/outbound/project/lib/station-http.ts`).
- `@re-cinq/lore-shared` is private. It has 112 export entries, and importing its barrel loads pg, dgraph-js-http, web-tree-sitter, @anthropic-ai/sdk, the OpenTelemetry SDK and the floor packages. pg and octokit are only its devDependencies.
- `apps/lore-api/openapi.json` (201 paths, generated from the routes' zod schemas) is always `info.version: 0.1.0`, and most success responses are declared as untyped.
- Custom station services are already possible: `@re-cinq/floor-station` and `@re-cinq/floor-client` are public, packs can add `kind: service` stations, and `website/src/content/docs/station-services/` shows how. But Lore's own stations lean on helpers from `lore-shared` and `lore-assembly-lines` (`resultTextFromOutput`, `parseReviewVerdict`, `eventLine`, `parsePullRequestUrl`) that nobody outside can install, and a station that calls lore-api writes its own `fetch` and its own types.
- `@re-cinq/floor-studio` runs a pack on a laptop and starts a test floor a station's worker can claim from, but nothing stands in for lore-api there.

Decisions taken on 2026-12-04:

- One package serves both programmatic callers and station authors.
- The SDK is fully typed, and every wire type is reused from the generated OpenAPI types, never written by hand.
- Context is read only through the context builder (backend `lore-v2`). The template assembly (`template`, backend `lore`/`utopia`/`both`) is legacy and is not in the SDK.
- Dgraph is being removed (#2958, #2959), so the SDK has no knowledge-graph view.
- Stations are developed locally with floor studio, against a fake Lore the SDK ships.
- The story and its tickets are filed once this spec is merged.

## User Scenarios *(mandatory)*

### User Story 1 - A script drives Lore with a token (Priority: P1)

A developer installs `@re-cinq/lore-sdk`, builds a `LoreClient` with Lore's URL and a scoped token, and reads and writes context, memory, tasks, runs, loops and plans of a repository, with every argument and answer typed.

**Why this priority**: it is the SDK; the other stories build on the client.

**Independent Test**: pack the tarball, install it in an empty folder, and run a script against a local Lore stack that writes a memory, builds context, lists a repository's tasks and runs, and reads its loops.

**Acceptance Scenarios**:

1. **Given** a token with `read` scope, **When** the script calls `lore.project("acme/payments").loops.list()`, **Then** it gets every loop of the repository with its switch and pause, typed as the route declares it.
2. **Given** a token with `read` scope, **When** the script switches a loop on, **Then** the call rejects with a `LoreError` whose `code` is `insufficient_scope` and whose `status` is 403.
3. **Given** an org whose context builder is switched off, **When** the script builds context, **Then** the call rejects with `LoreError` code `context_builder_off` instead of returning a block from the template assembly.

### User Story 2 - A station author builds a station on a laptop (Priority: P1)

A station author writes a `kind: service` station with `@re-cinq/floor-station` and the SDK, opens their pack in floor studio, starts the SDK's fake Lore, runs the worker, and drives the line from the studio page, with no cluster.

**Why this priority**: building stations is the reason the SDK exists; without a local loop every change is a deploy.

**Independent Test**: in CI, start the studio's test floor and the fake Lore, run the example station from the quick guide, start the example line, and check that the station's visit reported and the line settled.

**Acceptance Scenarios**:

1. **Given** the studio's `FLOOR_*` and the fake Lore's `LORE_*` exported, **When** the worker runs and the line is started from the studio, **Then** the worker claims the service visit, reads the seeded memory through `LoreClient.fromEnv()`, and reports an outcome the studio shows.
2. **Given** the same station code, **When** it runs in the cluster with the chart's `LORE_API_URL` and `LORE_TOKEN`, **Then** it calls the real lore-api with no change to the code.
3. **Given** a fake Lore started with a read-only token, **When** the station writes, **Then** the write rejects with the same `LoreError` the real Lore would give.

### User Story 3 - A release publishes the SDK (Priority: P2)

A Lore release tag publishes `@re-cinq/lore-sdk` at the release's version, with provenance, from the public repository, with no token stored anywhere.

**Why this priority**: until a release publishes it, nobody can install it.

**Independent Test**: run the publish workflow's version stamping against a tag, and the mirror-guard test against the workflow.

**Acceptance Scenarios**:

1. **Given** the tag `v2.5.0` on the public repository, **When** the publish workflow runs, **Then** npm holds `@re-cinq/lore-sdk@2.5.0` with a provenance statement.
2. **Given** the same tag on the private repository, **When** its workflows run, **Then** no job publishes.

### User Story 4 - Lore's own code uses the SDK (Priority: P3)

Lore's own stations and HTTP adapters use the SDK's code, so each adapter and helper exists once and the published package is the code Lore runs.

**Why this priority**: a second copy would drift from the first; it does not change what a caller sees.

**Independent Test**: Lore's stations and lore-api tests pass importing the moved adapters and helpers from the SDK, and a search finds no second copy.

**Acceptance Scenarios**:

1. **Given** the moved HTTP adapters, **When** `createStationProject` builds a station's Project, **Then** it uses the SDK's adapters.

### Edge Cases

- A Lore server older than the SDK: a route the server lacks answers 404, which the SDK reports as `not_found` naming the route.
- The fake Lore is restarted: it prints a new token, and a worker with the old one gets `unauthorized`.
- A station calls a route the fake Lore does not serve: the fake answers 501 naming the route, and the SDK reports `not_implemented`.
- A pack line fans out: floor studio refuses a whole-line test run of it; the quick guide names the limit.
- An agent on a Gemini model: floor studio cannot run it locally today; the quick guide names the workaround.
- A 429 from lore-api: the SDK reports `rate_limited` with the seconds to wait, and does not retry by itself.

## Requirements *(mandatory)*

### Functional Requirements

#### The package

- **FR-001**: A new workspace `libs/sdk` MUST build the package `@re-cinq/lore-sdk` with three entry points: `.` (the client), `./station` (station helpers) and `./testing` (`createTestLore`), plus a `lore-sdk` binary for the fake Lore.
- **FR-002**: The package's only runtime dependency MUST be `zod`; `@re-cinq/floor-station` is an optional peer dependency used only by `./station`. A test MUST fail when any file of the built package imports `@re-cinq/lore-*`, `dgraph-js-http`, `pg`, `octokit`, or any package not listed here.
- **FR-003**: Importing any entry point MUST open no connection, start no timer and read no environment variable; only `LoreClient.fromEnv()` reads the environment.

#### The contract and its types

- **FR-004**: `info.version` in `apps/lore-api/openapi.json` MUST be the Lore release version, stamped at release as the chart version is, and `0.0.0` between releases.
- **FR-005**: Every route the SDK calls MUST declare its request and its 2xx responses with a concrete zod schema through `zodResponse`; none of them may contain `z.unknown()` or `z.any()`. `AssembledContextSchema.sections` in `apps/lore-api/src/transport/routes/context/context.ts` is one to fix.
- **FR-006**: A test MUST walk the routes the SDK calls in `openapi.json` and fail on a request or 2xx response that is missing, empty, or holds an untyped node.
- **FR-007**: The SDK's wire types MUST be generated from `openapi.json` by the same `openapi-typescript` step that makes `apps/web-ui/src/lib/api/schema.d.ts`, and every request, query, path parameter and response type the SDK exposes MUST be an alias over the generated `paths` or `components["schemas"]`. The SDK MUST declare no interface of its own for wire data.
- **FR-008**: A change to the response schema of a route the SDK calls MUST fail the SDK's build until the SDK is changed with it.
- **FR-009**: Type tests MUST pin the argument and return types of every public method.

#### The client

- **FR-010**: `new LoreClient({ url, token })` MUST build a client; `LoreClient.fromEnv()` MUST read `LORE_API_URL` and `LORE_TOKEN`, and throw a `LoreError` with code `not_configured` naming the missing variable when either is unset.
- **FR-011**: The client MUST send the token as `Authorization: Bearer` and MUST never write it to a log, an error message or an error's fields.
- **FR-012**: `client.project("owner/repo")` MUST give the repository's views, each calling the existing lore-api route named here:
  - `context.build({ query, maxTokens? })`: `POST /api/context` with `backend: "lore-v2"` and the repository;
  - `tasks.recent(limit)`: `GET /api/repo-tasks`;
  - `loops.list()`, `loops.setEnabled(kind, on)`, `loops.resume(kind)`, `loops.startTicket(issue)`: the routes under `/api/repos/{owner}/{repo}/loops`;
  - `plans.list()`, `plans.approve(id)`: the routes under `/api/repos/{owner}/{repo}/plans`;
  - `issues.list()`, `issues.get(n)`, `issues.create(...)`, `issues.update(n, ...)`: the routes under `/api/repos/{owner}/{repo}/issues`;
  - `tickets.search(query)`: `GET /api/repos/{owner}/{repo}/tickets/search`;
  - `trace.document(kind)`: `GET /api/repos/{owner}/{repo}/trace/{kind}`;
  - `chunks.list(kind)`: `GET /api/repos/{owner}/{repo}/chunks/{kind}`.
- **FR-013**: The client MUST give the org-wide views: `memory.write`, `memory.search` (`POST /api/memory`, `GET /api/memory-search`), `episodes.write` (`POST /api/episode`), `runs.list({ repo? })` (`GET /api/floor-runs`), `runs.get(id)` (`GET /api/assembly-runs/{id}`) with `nodeLogs(node)` (`GET /api/assembly-runs/{id}/nodes/{name}/logs`), and `lines.start(lineId, args)` (`POST /api/floor/assembly-lines/{lineId}/start`).
- **FR-014**: `context.build` MUST accept no `template` and no `backend`. When the context builder is switched off for the org, the route MUST say so in its response, and the SDK MUST reject with `LoreError` code `context_builder_off`; the route's answer to every other caller is unchanged.
- **FR-015**: The SDK MUST have no view over the knowledge graph, over a route that needs a database pool, or over task creation from a description, which lore-api refuses (`specs/external-floor` FR16.7).

#### Errors

- **FR-016**: Every method MUST resolve to the route's typed answer or reject with one `LoreError` carrying `status` (absent for a network failure), `code`, `message` (naming the method and the route) and, for `rate_limited`, `retryAfterSeconds`.
- **FR-017**: `LoreError.code` MUST be one of `not_configured`, `unauthorized` (401), `insufficient_scope` (403), `not_found` (404), `rate_limited` (429), `no_floor` (503 `no_floor`), `context_builder_off`, `not_implemented` (501), `unreachable` (no answer) or `bad_response` (an answer that fails its schema).
- **FR-018**: The SDK MUST validate every answer against its generated schema and reject a mismatch as `bad_response`, naming the first failing path.
- **FR-019**: The SDK MUST NOT retry a request by itself.

#### Station helpers

- **FR-020**: `@re-cinq/lore-sdk/station` MUST export `resultTextFromOutput`, `parseReviewVerdict`, `eventLine` and `parsePullRequestUrl`, moved from `libs/assembly-lines` and `libs/shared`; those packages MUST import them from the SDK, and no second copy MUST remain.
- **FR-021**: The HTTP adapters `station-http.ts`, `chunks-http.ts`, `task-store-http.ts`, `agent-defs-http.ts` and `http-auth.ts` under `libs/shared/src/outbound/project/` MUST move into the SDK, and `libs/shared` MUST import them from there.

#### Local development

- **FR-022**: `npx @re-cinq/lore-sdk fake [--seed <file>] [--port <n>] [--scope <scope>]...` MUST start an HTTP server on `127.0.0.1` that serves every route the SDK calls, answers from the seed, and prints `LORE_API_URL=…` and `LORE_TOKEN=…` in the shape floor studio prints its `FLOOR_*` lines.
- **FR-023**: The fake Lore MUST check the token and its scopes with the same rules as lore-api (`x-required-scope` in `openapi.json`), giving the same status and error codes, and MUST answer 501 naming the route for a route it does not serve.
- **FR-024**: Where an in-memory double of a port already exists (`task-store-memory.ts`, `chunks-memory.ts` and the like, under `libs/shared/src/outbound/project/`), the fake Lore MUST be built on it, moved into the SDK rather than rewritten. A new double is written only for a view that has none.
- **FR-025**: The seed MUST be a JSON file validated by a schema the SDK exports; an invalid seed MUST stop the start with exit 1 naming the first failing path.
- **FR-026**: `createTestLore(seed)` from `@re-cinq/lore-sdk/testing` MUST give a `LoreClient` backed by the same doubles in the same process, for unit tests.

#### Floor studio

- **FR-027**: The package MUST name the `@re-cinq/floor-station` and `@re-cinq/floor-studio` version range it is tested with.
- **FR-028**: CI MUST run the quick guide's example end to end without a browser: start the studio's test floor through `@re-cinq/floor-studio/backend`, start the fake Lore, run the example station, start the example line, and fail unless the station's visit reported and the line settled.
- **FR-029**: A floor issue MUST be filed for floor studio to run agents on Gemini models. Today it runs only `claude` and `codex` (`commandBuilders` in `floor/packages/studio/src/run/agent-command.ts`), and 20 of the 35 agents Lore's pack exports are on Gemini.

#### Publishing

- **FR-030**: The SDK MUST be published by the npm publish workflow of `specs/npx-install` (FR-027 to FR-029 there), on the public mirror only, on `vX.Y.Z` tags, with provenance and trusted publishing, and with the version stamped from the tag.
- **FR-031**: The package manifest MUST follow ADR-045: `@re-cinq` scope, Apache-2.0, ESM, `files: ["dist"]`, an `exports` map with `types` first, `publishConfig.access: public`, `repository.directory: libs/sdk`.
- **FR-032**: `libs/sdk/CHANGELOG.md` MUST follow Keep a Changelog 1.1.0 with an `[Unreleased]` section, and a pull request that changes `libs/sdk/src` or a route the SDK calls MUST add an entry there.
- **FR-033**: ADR-045 MUST carry an amendment allowing more than one package to be published from this monorepo from the public mirror's release tag, with one changelog per package.

#### Documentation

- **FR-034**: A new website section `website/src/content/docs/sdk/` MUST cover installing and authenticating (which scope each view needs), one page per view group, errors, and versioning.
- **FR-035**: The website build MUST generate a reference from the SDK's public types (TypeDoc).
- **FR-036**: A quick guide, `website/src/content/docs/station-services/local-setup.md`, linked first from `overview.md`, MUST take a station author from nothing to a station running in floor studio against the fake Lore: prerequisites, the pack template, the station, the studio, the fake Lore, the worker, running the line, pointing at another Lore with a read token, shipping, and troubleshooting.
- **FR-037**: `overview.md`, `create.md` and `example.md` under `website/src/content/docs/station-services/` MUST use `LoreClient.fromEnv()` and the station helpers in place of hand-written `fetch` and helpers.
- **FR-038**: `docs/using-lore/pack-layout-reference.md`, `docs/using-lore/developer.md`, `docs/using-lore/platform-engineer.md` and `CLAUDE.md` MUST point to the SDK.
- **FR-039**: Every TypeScript example in the SDK section and the station-services guide MUST be type-checked against the built package by the `docs-site` check.

## Success Criteria *(mandatory)*

- **SC-001**: A station author with Node 22 and `claude` goes from an empty folder to a station answering a visit in floor studio in under 15 minutes by following the quick guide.
- **SC-002**: `npm ls --all` in a folder where only `@re-cinq/lore-sdk` is installed lists only `zod` beside it.
- **SC-003**: No public method of the SDK has `any` or `unknown` in its argument or return type.
- **SC-004**: Every release tag after the first publish puts the same version of the SDK on npm with provenance.

## Assumptions

- `specs/npx-install` builds the npm publish workflow; if the SDK ships first, it builds that workflow to the same requirements.
- A person does the first publish with a short-lived npm token and registers the trusted publisher, as ADR-045 describes.
- A person accepts the ADR-045 amendment.
- Exporting Lore's pack and reading it with floor studio's reader (`readCollectionView`) on 2026-12-04 gave 15 lines, 35 agents, 32 skills and nothing refused. Only `feature-planning` fans out, and no line pins a station.

## Out of Scope

- Loops declared by a pack: `LOOP_KINDS` and `LOOP_BY_LINE` (`libs/shared/src/domain/loops/`) stay a closed list.
- A Python or Go SDK.
- Publishing `@re-cinq/lore-shared` or `@re-cinq/lore-server-core`.
- Running Gemini agents in floor studio, which is floor's work (FR-029).
