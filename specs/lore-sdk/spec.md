# Feature Specification: Lore SDK on npm

| Feature | Lore SDK on npm |
| ------- | --------------- |
| Branch  | lore-sdk-spec   |
| Status  | In Progress     |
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

- **FR-001**: A new workspace `libs/sdk` MUST build the package `@re-cinq/lore-sdk` with the entry points `.` (the client), `./routes.js` (`SDK_ROUTES`, the routes it calls, which lore-api's own checks read), `./station` (station helpers) and `./testing` (`createTestLore`), plus a `lore-sdk` binary for the fake Lore.
- **FR-002**: The package's only runtime dependency MUST be `zod`; `@re-cinq/floor-station` is an optional peer dependency used only by `./station`. A test MUST fail when any file of the built package imports `@re-cinq/lore-*`, `dgraph-js-http`, `pg`, `octokit`, or any package not listed here. ([validated by imports nothing but zod and its own files @964733e8](../../libs/sdk/src/package-boundary.test.ts#L30), [validated by finds node:http, @re-cinq/lore-shared, a bare pg import and a dynamic web-tree-sitter import @f97431b2](../../libs/sdk/src/package-boundary.test.ts#L42))
- **FR-003**: Importing any entry point MUST open no connection, start no timer and read no environment variable; only `LoreClient.fromEnv()` reads the environment. ([validated by reads no LORE variable, fetches nothing and starts no timer when its index or routes entry is imported @e63bd7b6](../../libs/sdk/src/package-boundary.test.ts#L55))

#### The contract and its types

- **FR-004**: The served document (`GET /api/openapi.json`) MUST name as `info.version` the Lore release the install runs, read from `LORE_RELEASE`, which the chart sets from a `vX.Y.Z` image tag, and `0.0.0` on an install deployed by commit; the committed `apps/lore-api/openapi.json` MUST name `0.0.0`, so a release needs no commit. ([validated by names version 2.4.0 on an install whose LORE_RELEASE is v2.4.0 @ddc862bc](../../apps/lore-api/src/transport/routes/openapi/openapi.test.ts#L42), [validated by names version 0.0.0 on an install deployed by commit, with LORE_RELEASE unset or a commit tag @b47f834a](../../apps/lore-api/src/transport/routes/openapi/openapi.test.ts#L49), [validated by names version 0.0.0 when generated with no version, as the committed openapi.json is @bfc78c99](../../apps/lore-api/src/transport/openapi/build-document.test.ts#L438))
- **FR-005**: Every route the SDK calls MUST declare its request and its 2xx responses with a concrete zod schema through `zodResponse`; none of them may contain `z.unknown()` or `z.any()`. A free-form JSON value is `JsonValueSchema` (`libs/shared/src/domain/json-value.ts`), a named recursive schema the document publishes once as the component `JsonValue`. ([validated by accepts a nested value of strings, numbers, booleans, null, arrays and objects @7c192551](../../libs/shared/src/domain/json-value.test.ts#L5), [validated by refuses undefined, a function and a Date nested in an object @b4a1fd4c](../../libs/shared/src/domain/json-value.test.ts#L18), [validated by accepts a code-review run with its git and value start items @fd26cba6](../../libs/shared/src/outbound/floor/floor-run-view.test.ts#L6), [validated by refuses a run without its lineHash @89c1988b](../../libs/shared/src/outbound/floor/floor-run-view.test.ts#L10), [validated by accepts a git item with its sha and refuses an item of kind blob @41fef41d](../../libs/shared/src/outbound/floor/floor-run-view.test.ts#L18), [validated by accepts a trace of one included Conventions section with its CLAUDE.md item @afb61e3a](../../libs/shared/src/outbound/project/knowledge/context-assembly-wire.test.ts#L44), [validated by refuses a section whose status is pending @c30da00d](../../libs/shared/src/outbound/project/knowledge/context-assembly-wire.test.ts#L48), [validated by accepts a header with its tokens and refuses one without truncated @f4434317](../../libs/shared/src/outbound/project/knowledge/context-assembly-wire.test.ts#L59), [validated by publishes JsonValue once under components.schemas for a record of JSON values @1ac155fb](../../apps/lore-api/src/transport/openapi/build-document.test.ts#L345), [validated by refuses a start item of kind blob, one with no by and one with a numeric sha, naming the kinds it takes @a38f5345](../../apps/lore-api/src/transport/routes/floor/line-start-body.test.ts#L177), [validated by passes the floor only the kind, ref, by and sha of an item, dropping a field it does not know @96262ff2](../../apps/lore-api/src/transport/routes/floor/line-start-body.test.ts#L190), [validated by are each typed end to end, request and 2xx answers, with no open node @d3e5e911](../../apps/lore-api/src/transport/openapi/untyped-nodes.test.ts#L177))
- **FR-005a**: A recursive schema MUST reach the document as one entry of `components.schemas` under its `.meta({ id })`, every reference pointing there, and a field that happens to be named `definitions` stays a field; two different shapes under one id MUST fail the generation; generating the document MUST fail, naming the route or component that carries it, for a recursive schema without an id. ([validated by publishes ProbeTree once under components.schemas and points both routes' references at it @411de364](../../apps/lore-api/src/transport/openapi/build-document.test.ts#L309), [validated by refuses an unnamed recursive schema, naming the route that carries it @07742022](../../apps/lore-api/src/transport/openapi/build-document.test.ts#L420), [validated by keeps an answer's own field named definitions where it is @1312f8cc](../../apps/lore-api/src/transport/openapi/build-document.test.ts#L334), [validated by refuses ProbeTwin published under one id with two different shapes @2581cf53](../../apps/lore-api/src/transport/openapi/build-document.test.ts#L375), [validated by refuses an unnamed recursive request body, naming POST /api/four @642677fd](../../apps/lore-api/src/transport/openapi/build-document.test.ts#L395))
- **FR-006**: A test MUST walk the routes the SDK calls (`SDK_ROUTES`, `libs/sdk/src/routes.ts`) in the generated document and fail on an operation with no 2xx answer, on a 2xx answer or a declared request body with no JSON schema, and on an untyped node in either or in a parameter: a schema with no type, an object open to any field, a reference to a schema the document lacks, or an array of such. A route that takes no body (a `DELETE`, an approval) declares none. ([validated by are each typed end to end, request and 2xx answers, with no open node @d3e5e911](../../apps/lore-api/src/transport/openapi/untyped-nodes.test.ts#L177), [validated by names res200.meta for a z.unknown() field @7eff3f53](../../apps/lore-api/src/transport/openapi/untyped-nodes.test.ts#L45), [validated by names res200.run for a loose object and res200.line for a catchall of unknown @c9fe64dd](../../apps/lore-api/src/transport/openapi/untyped-nodes.test.ts#L61), [validated by names body.extra in the request body @4c8e1247](../../apps/lore-api/src/transport/openapi/untyped-nodes.test.ts#L89), [validated by answers missing for a route the document lacks @482d48b6](../../apps/lore-api/src/transport/openapi/untyped-nodes.test.ts#L165), [validated by names res2xx for an operation that declares no 2xx answer @e6382000](../../apps/lore-api/src/transport/openapi/untyped-nodes.test.ts#L109), [validated by names res200 for a 2xx answer with no JSON content @07b5e689](../../apps/lore-api/src/transport/openapi/untyped-nodes.test.ts#L118), [validated by names query.filter for a query parameter of any shape @63dd4303](../../apps/lore-api/src/transport/openapi/untyped-nodes.test.ts#L138), [validated by names res200.owner for a reference to a schema the document lacks @b46d4f6d](../../apps/lore-api/src/transport/openapi/untyped-nodes.test.ts#L148), [validated by finds nothing in an answer of named strings, numbers and an enum @1f8f0230](../../apps/lore-api/src/transport/openapi/untyped-nodes.test.ts#L37), [validated by names res200.args for a record of unknown values @0ed4f515](../../apps/lore-api/src/transport/openapi/untyped-nodes.test.ts#L53), [validated by names the items of res200.rows for an array of unknown items, and a field inside a union branch @88d3c69b](../../apps/lore-api/src/transport/openapi/untyped-nodes.test.ts#L75), [validated by finds nothing in a record of strings or in a record of JSON values @cd08bb7a](../../apps/lore-api/src/transport/openapi/untyped-nodes.test.ts#L98), [validated by names body for a declared request body with no JSON schema @3e885c5f](../../apps/lore-api/src/transport/openapi/untyped-nodes.test.ts#L128))
- **FR-007**: The SDK's wire types MUST be generated from `openapi.json` by the same `openapi-typescript` step that makes `apps/web-ui/src/lib/api/schema.d.ts`, and every request, query, path parameter and response type the SDK exposes MUST be an alias over the generated `paths` or `components["schemas"]`. The SDK MUST declare no interface of its own for wire data. A path parameter MUST be published with the type of the route's `validate.params` schema (a loop's key as the enum of loop kinds, an issue number as a number), and `string` only where the route declares none. A recursive component such as `JsonValue` MUST be generated as a type alias that names itself, since `openapi-typescript` writes it as a property of `components` that TypeScript can only type `any`. The SDK's copy is cut by `libs/sdk/scripts/gen-contract.ts` to the routes in `SDK_ROUTES` and the components they reach, with their 2xx answers only, and `scripts/check-openapi-drift.sh` fails a stale copy. ([validated by publishes the loop switch's key as the enum of loop kinds its params schema names @29a12b19](../../apps/lore-api/src/transport/openapi/build-document.test.ts#L143), [validated by answers a run's args as JSON values, which undefined is not, rather than any or unknown @fdaecd45](../../libs/sdk/src/public-types.test.ts#L145), [validated by holds the answers of the 20 routes SDK_ROUTES names and of no other @d18ffc3d](../../libs/sdk/src/contract.test.ts#L6), [validated by publishes a path parameter as a string where the route declares no params schema @aedc23f2](../../apps/lore-api/src/transport/openapi/build-document.test.ts#L167))
- **FR-008**: A change to the response schema of a route the SDK calls MUST fail the SDK's build until the SDK is changed with it.
- **FR-009**: Type tests MUST pin the argument and return types of every public method. ([validated by pins every repository view to its route's request and answer @5b1368b7](../../libs/sdk/src/public-types.test.ts#L16), [validated by pins every organization view to its route's request and answer @b6e82f0a](../../libs/sdk/src/public-types.test.ts#L94), [validated by builds a LoreClient from a url and token, timeoutMs optional, or from the environment @de98bac2](../../libs/sdk/src/public-types.test.ts#L125), [validated by names the seven loop kinds a loop switch takes, so a misspelt kind does not compile @910bda45](../../libs/sdk/src/public-types.test.ts#L132))

#### The client

- **FR-010**: `new LoreClient({ url, token, timeoutMs?, fetch? })` MUST build a client, sending every call through `fetch` when one is given and the global `fetch` otherwise; `LoreClient.fromEnv()` MUST read `LORE_API_URL` and `LORE_TOKEN`, and throw a `LoreError` with code `not_configured` naming the missing variable when either is unset or empty. `client.project(repo)` MUST throw `bad_request` for a name that is not `owner/name`. ([validated by sends every call through the fetch it was given @d403c830](../../libs/sdk/src/lore-client.views.test.ts#L444), [validated by builds a client for LORE_API_URL with LORE_TOKEN @ea3c1256](../../libs/sdk/src/lore-client.errors.test.ts#L268), [validated by throws not_configured naming the missing variable for %o @8895b06b](../../libs/sdk/src/lore-client.errors.test.ts#L283), [validated by refuses %s with bad_request @b5855c79](../../libs/sdk/src/lore-client.errors.test.ts#L245))
- **FR-011**: The client MUST send the token as `Authorization: Bearer`, MUST send no `Authorization` header when the token is empty (a local lore-api that asks for none), and MUST never write it to a log, an error message or an error's fields. ([validated by sends the route its request and answers its typed body: %s @72d1a7b1](../../libs/sdk/src/lore-client.views.test.ts#L409), [validated by sends no Authorization header when the token is empty @9ca8c9a1](../../libs/sdk/src/lore-client.views.test.ts#L436), [validated by keeps the token out of every message and out of the inspected client @42a5ed8b](../../libs/sdk/src/lore-client.errors.test.ts#L169))
- **FR-012**: `client.project("owner/repo")` MUST give the repository's views, each calling the existing lore-api route named here:
  - `context.build({ query, max_tokens? })`: `POST /api/context` with `backend: "lore-v2"` and the repository; ([validated by sends the route its request and answers its typed body: %s @72d1a7b1](../../libs/sdk/src/lore-client.views.test.ts#L389))
  - `tasks.recent(limit?)`: `GET /api/repo-tasks`; ([validated by sends the route its request and answers its typed body: %s @72d1a7b1](../../libs/sdk/src/lore-client.views.test.ts#L389))
  - `loops.list()`, `loops.enable(key)`, `loops.disable(key)`, `loops.resume(key)`, `loops.startTicket(issue)`: the routes under `/api/repos/{owner}/{repo}/loops`; ([validated by sends the route its request and answers its typed body: %s @72d1a7b1](../../libs/sdk/src/lore-client.views.test.ts#L389))
  - `plans.list()`, `plans.approve(id, { approvedBy })`: the routes under `/api/repos/{owner}/{repo}/plans`; ([validated by sends the route its request and answers its typed body: %s @72d1a7b1](../../libs/sdk/src/lore-client.views.test.ts#L389))
  - `issues.list({ state?, labels? })`, `issues.get(n)`, `issues.create(draft)`, `issues.update(n, edit)`: the routes under `/api/repos/{owner}/{repo}/issues`. The list route declares its query, `state` (`open` or `closed`, `open` when absent) and `labels` (comma-separated, every one required), and answers 400 to any other `state`; ([validated by sends the route its request and answers its typed body: %s @72d1a7b1](../../libs/sdk/src/lore-client.views.test.ts#L409), [validated by lists re-cinq/lore's open issues carrying both lore-managed and priority:high @eac4d245](../../apps/lore-api/src/transport/routes/repos/station-issue-links.test.ts#L93), [validated by lists re-cinq/lore's open issues when no state is named @dea1fe6c](../../apps/lore-api/src/transport/routes/repos/station-issue-links.test.ts#L106), [validated by answers 400 for an issue list whose state is all, and reads no issue @6c97071b](../../apps/lore-api/src/transport/routes/repos/station-issue-links.test.ts#L119))
  - `tickets.search(query)`: `GET /api/repos/{owner}/{repo}/tickets/search`; ([validated by sends the route its request and answers its typed body: %s @72d1a7b1](../../libs/sdk/src/lore-client.views.test.ts#L389))
  - `trace.read(kind, query?)`: `GET /api/repos/{owner}/{repo}/trace/{kind}`. ([validated by sends the route its request and answers its typed body: %s @72d1a7b1](../../libs/sdk/src/lore-client.views.test.ts#L389))

  Arguments carry the route's own field names (`max_tokens`, `approvedBy`), so they are the generated types and not a renamed copy. ([validated by sends the route its request and answers its typed body: %s @a5691fc1](../../libs/sdk/src/lore-client.views.test.ts#L388))

  The SDK has no `chunks` view: `GET /api/repos/{owner}/{repo}/chunks/{kind}` answers rows of a different shape per kind, and serves Lore's own stations only.
- **FR-013**: The client MUST give the org-wide views: `memory.write`, `memory.search` (both `POST /api/memory`, `memory.search` with `action: "search"`, whose hits are typed; `GET /api/memory-search` answers untyped rows and is not used), `episodes.write` (`POST /api/episode`), `runs.list({ repo? })` (`GET /api/floor-runs`), `runs.get(id)` (`GET /api/assembly-runs/{id}`), `runs.nodeLogs(id, node)` (`GET /api/assembly-runs/{id}/nodes/{name}/logs`), and `lines.start(lineId, start)` (`POST /api/floor/assembly-lines/{lineId}/start`). `memory.write` and `memory.search` take the route's body without its `action`. ([validated by sends the route its request and answers its typed body: %s @a5691fc1](../../libs/sdk/src/lore-client.views.test.ts#L388))
- **FR-014**: `context.build` MUST accept no `template` and no `backend`. `POST /api/context` MUST answer `builder`: `on` when the context builder wrote the block, `off` when it was not asked (no query, or switched off for the org) and `failed` when it failed and the template assembly answered instead; the SDK MUST reject `off` with `LoreError` code `context_builder_off` and `failed` with `context_builder_failed`. ([validated by answers on, off and failed for on, off and a failure with its reason @13fc55ad](../../apps/lore-api/src/work/context/built-or-assembled.test.ts#L49), [validated by assembles from lore when the request names backend=lore-v2 and the settings page says off @db9ebd7b](../../apps/lore-api/src/transport/routes/context/context.test.ts#L306), [validated by answers builder off with the repo's stored context when the request carries no query @47c2a675](../../apps/lore-api/src/transport/routes/context/context.test.ts#L325), [validated by rejects context.build with %s's code when the builder answered %s @ae8690bf](../../libs/sdk/src/lore-client.errors.test.ts#L154))
- **FR-015**: The SDK MUST have no view over the knowledge graph, over a route that needs a database pool, or over task creation from a description, which lore-api refuses (`specs/external-floor` FR16.7).

#### Errors

- **FR-016**: Every method MUST resolve to the route's typed answer or reject with one `LoreError` carrying `status` (absent for a network failure), `code`, `message` (naming the method and the route) and, for `rate_limited`, `retryAfterSeconds`. lore-api refuses with `{ error }` or with a problem document `{ title, detail }`; either one's word is the error's `reason`. ([validated by answers insufficient_scope for a 403 whose error is insufficient_scope, naming the method and route @d51ea6fa](../../libs/sdk/src/lore-error.test.ts#L25), [validated by answers the status alone when the body names no reason @2544ce6d](../../libs/sdk/src/lore-error.test.ts#L98), [validated by answers rate_limited with the seconds of Retry-After, and none when the header is absent, empty or not a number @f8b294cf](../../libs/sdk/src/lore-error.test.ts#L82), [validated by rejects a 429 with rate_limited and the 60 seconds Retry-After names @3a297225](../../libs/sdk/src/lore-client.errors.test.ts#L90), [validated by rejects with unreachable, naming the route and the address, when nothing listens @3ecb7692](../../libs/sdk/src/lore-client.errors.test.ts#L187), [validated by is an Error named LoreError carrying its code @8f509a90](../../libs/sdk/src/lore-error.test.ts#L109))
- **FR-017**: `LoreError.code` MUST be one of `not_configured`, `bad_request` (400, or a repository name that is not `owner/name`), `unauthorized` (401), `insufficient_scope` (403 `insufficient_scope`), `forbidden` (any other 403), `not_found` (404), `conflict` (409), `rate_limited` (429), `not_implemented` (501), `no_floor` (503 `no_floor`), `unavailable` (any other status outside 2xx), `context_builder_off`, `context_builder_failed`, `unreachable` (no answer) or `bad_response` (an answer that fails its schema, or a 2xx status its route does not name). ([validated by answers %i as %s @8f8686b8](../../libs/sdk/src/lore-error.test.ts#L65), [validated by answers forbidden for any other 403, and reads a problem document's title as the reason @b4570f3c](../../libs/sdk/src/lore-error.test.ts#L35), [validated by answers no_floor for a 503 whose reason is no_floor, unavailable for another 503 @50d5b368](../../libs/sdk/src/lore-error.test.ts#L69), [validated by rejects with %s @9872ed5d](../../libs/sdk/src/lore-client.errors.test.ts#L86))
- **FR-018**: The SDK MUST validate every answer against its generated schema and reject a mismatch as `bad_response`, naming the first failing path. ([validated by rejects with bad_response naming the field when a loop's key is not a loop kind @d2a5528b](../../libs/sdk/src/lore-client.errors.test.ts#L113), [validated by rejects with bad_response for a 2xx status the route's contract does not name @5743510c](../../libs/sdk/src/lore-client.errors.test.ts#L137), [validated by rejects with bad_response at the root when a 200 body is not JSON @69607efe](../../libs/sdk/src/lore-client.errors.test.ts#L126))
- **FR-019**: The SDK MUST NOT retry a request by itself, and MUST give up on one with `unreachable` once `timeoutMs` (30 seconds by default) passes with no answer. ([validated by sends a refused request once and never again @7c9374a0](../../libs/sdk/src/lore-client.errors.test.ts#L105), [validated by rejects with unreachable once timeoutMs passes with no answer @e1b5ae4e](../../libs/sdk/src/lore-client.errors.test.ts#L225), [validated by rejects with unreachable, naming the route and the address, when nothing listens @3ecb7692](../../libs/sdk/src/lore-client.errors.test.ts#L187), [validated by rejects with unreachable when the body stops arriving before timeoutMs passes @dc94eaf9](../../libs/sdk/src/lore-client.errors.test.ts#L207))

#### Station helpers

- **FR-020**: `@re-cinq/lore-sdk/station` MUST export `resultTextFromOutput`, `parseReviewVerdict`, `eventLine`, `isAttributedLine` and `parsePullRequestUrl`, moved from `libs/assembly-lines` and `libs/shared`; those packages and Lore's stations MUST import them from the SDK, and no second copy MUST remain. `parsePullRequestUrl(url, host?)` reads the host as an argument, `github.com` when absent, because the SDK reads no Lore setting; Lore's own callers pass `githubHost()`. ([validated by pins each helper's arguments and answer @0c08bb04](../../libs/sdk/src/station/station-types.test.ts#L12), [validated by reads re-cinq/lore and 412 from https://github.com/re-cinq/lore/pull/412 @17bbe1e6](../../libs/sdk/src/station/pull-request-url.test.ts#L5), [validated by refuses a github.com pull request url when the host is ghe.example.com @aeddc703](../../libs/sdk/src/station/pull-request-url.test.ts#L39), [validated by maps APPROVED to success and CHANGES_REQUESTED to changes_requested @66449896](../../libs/sdk/src/station/review-verdict.test.ts#L5), [validated by unwraps a result line nested in a {source,event} attribution envelope @769fa5d4](../../libs/sdk/src/station/agent-output.test.ts#L91))
- **FR-021**: _(Amended 2026-12-04, #4137: the adapters stay in `libs/shared` and are built on the SDK, so the SDK keeps no Lore-only route and no retry, FR-002 and FR-019.)_ `libs/shared` MUST depend on `@re-cinq/lore-sdk`, never the reverse. Its station adapters MUST call lore-api through `LoreClient` wherever the SDK has a view: the issue list, create and update, the trace document and the ticket search. `libs/shared` keeps its own wait on a 429 around those calls (`specs/external-floor` FR14.5b). The routes the SDK has no view of (pulls, settings, tasks, agent definitions, labels, sub-issues, branches, commits, chunks) keep their own HTTP code in `libs/shared`. ([validated by lists closed lore-managed issues with the label filter on the query @108e4a30](../../libs/shared/src/outbound/project/lib/station-http.test.ts#L163), [validated by posts title, body and labels to /issues and answers the filed #2263 @c3e72c84](../../libs/shared/src/outbound/project/lib/station-http.test.ts#L336), [validated by answers closed #12 at score 0.9 for query add login across all states, limit 5 @5b09753c](../../libs/shared/src/outbound/project/lib/station-http.test.ts#L397), [validated by rejects a refused issue list with forbidden and lore-api's reason after one attempt @6aa8d7fc](../../libs/shared/src/outbound/project/lib/station-http.test.ts#L76), [validated by imports nothing but zod and its own files @964733e8](../../libs/sdk/src/package-boundary.test.ts#L30), [validated by returns the spec document after lore-api answers 429 with Retry-After 0 once @7670555a](../../libs/shared/src/outbound/project/lib/station-http.test.ts#L32), [validated by lists open #3 after lore-api answers 429 with Retry-After 0 once @fb052b5e](../../libs/shared/src/outbound/project/lib/station-http.test.ts#L97), [validated by answers no tickets after lore-api answers 429 with Retry-After 0 once @4f8fe57b](../../libs/shared/src/outbound/project/lib/station-http.test.ts#L424), [validated by sends a rate-limited POST /issues once and rejects with rate_limited @9f9cb0d0](../../libs/shared/src/outbound/project/lib/station-http.test.ts#L116), [validated by links #2261 under #2260 and rewrites #2260's title and body @1b53b646](../../libs/shared/src/outbound/project/lib/station-http.test.ts#L368))

#### Local development

- **FR-022**: `npx @re-cinq/lore-sdk fake [--seed <file>] [--port <n>] [--scope <scope>]...` MUST start an HTTP server on `127.0.0.1` that serves every route the SDK calls, answers from the seed, and prints `LORE_API_URL=…` and `LORE_TOKEN=…` in the shape floor studio prints its `FLOOR_*` lines.
- **FR-023**: The fake Lore MUST check the token and its scopes with the same rules as lore-api (`x-required-scope` in `openapi.json`), giving the same status and error codes, and MUST answer 501 naming the route for a route it does not serve.
- **FR-024**: Where an in-memory double of a port already exists (`task-store-memory.ts` and the like, under `libs/shared/src/outbound/project/`), the fake Lore MUST be built on it, moved into the SDK rather than rewritten. A new double is written only for a view that has none.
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
