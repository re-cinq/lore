# Feature Specification: GET /api/repos/:owner/:repo/trace/{kind}

| Field      | Value                                                  |
|------------|--------------------------------------------------------|
| Feature    | Repo spec-traceability read route                      |
| Status     | In Progress                                            |
| Created    | 2026-06-10                                             |
| Owner      | Platform Engineering                                   |
| Route      | `GET /api/repos/:owner/:repo/trace/{specs\|spec-summaries\|adrs\|adr-summaries\|document\|source\|graph\|ring}` |
| Auth scope | `read` (default)                                       |
| Module     | `mcp-server/src/api/routes/trace.ts`                   |

This route serves a repo's spec-traceability graph to the web UI in UI-ready shapes — document lists, an ordered trace document, byte-exact source, a force-graph, and a per-statement coverage ring — through the shared Project.trace facade so the UI never touches storage directly.

## Problem Statement

The web UI is not a workspace member and must not read Postgres chunks or
Dgraph directly. It needs the spec-traceability graph projected into UI-ready
shapes: document path lists, an ordered `TraceDocument`, a byte-exact source
reassembly, a force-graph `SpecGraph`, and a per-statement-coverage `SpecRing`.
This route serves all of those through the shared `Project.trace` facade so the
graph stays the single source of truth and the UI never couples to storage.

## Interface

- **Method + path**: `GET /api/repos/:owner/:repo/trace/<kind>`
  (prefix `^/api/repos/[^/]+/[^/]+/trace/`).
  Implemented by the [route registration](../../../apps/lore-api/src/app/build-server.ts)
  dispatching to the [`handleTraceRoute` handler @43cc23fa](../../../apps/lore-api/src/transport/routes/trace/trace.ts#L35).
  The handler re-validates with `TRACE_RE`
  (`^/api/repos/([^/]+)/([^/]+)/trace/(specs|spec-summaries|adrs|adr-summaries|document|source|graph|ring)(?:\?(.*))?$`).
- **Auth scope**: `read` (the default — no `SCOPE_OVERRIDES` entry covers
  `/trace/`, and the override list is deliberately explicit so trace reads do
  not inherit the dark-factory `admin` scope).
- **Rate bucket**: `default` (200/min).
- **Query**: `?path=<file>` — required for `graph`, `document`, `source`, `ring`.

### Kinds and responses

| Kind | Query | `200` body |
|------|-------|-----------|
| `specs` | — | `{ specs: string[] }` (document paths) |
| `spec-summaries` | — | `{ summaries: SpecSummary[] }` |
| `adrs` | — | `{ adrs: string[] }` |
| `adr-summaries` | — | `{ summaries: AdrSummary[] }` |
| `graph` | `path` | `SpecGraph` (`{ nodes, links }`) |
| `document` | `path` | `TraceDocument` (ordered sections + statements + coverage) |
| `source` | `path` | `{ source: string \| null }` (byte-exact reassembly) |
| `ring` | `path` | `SpecRing` (sections + per-statement coverage) |

## Behavior

1. Dispatcher gates: rate-limit (`default`), then bearer auth —
   `getRequiredScope(url)` returns `read`. Missing token → 401; insufficient
   scope → 403. ([validated by `trace.test.ts@9ebaf715`](apps/lore-api/src/transport/routes/trace/trace.test.ts#L34))

2. `(req.url).match(TRACE_RE)` — on no match (unknown kind, missing path
   segment), write `404 { error: "not found" }` and return.
3. Destructure `owner`, `repo`, `kind`, `queryString`;
   `filePath = new URLSearchParams(queryString ?? "").get("path") ?? ""`.
4. `trace = (await projectFor("<owner>/<repo>")).trace` — the per-repo
   `Project` composition root. `projectFor` injects a real Dgraph client when
   `LORE_DGRAPH_HTTP` is set, else a `NoGraphTrace` port whose caller
   and graph-context reads answer empty and whose document reads throw naming
   the service. `LORE_TRACE_BACKEND` (`lore` by default, `utopia` or `both`)
   chooses who answers the `specs`, `spec-summaries`, `adrs`, `adr-summaries`,
   `document`, `source`, `graph` and `ring` kinds
   ([utopia-graph-mirror](../../utopia-graph-mirror/spec.md) FR21.6). ([validated by returns no callers and an empty graph context when no graph is configured @b12c9868](libs/shared/src/outbound/project/trace/trace-none.test.ts#L7), [throws naming lore-api for a document read when no graph is configured @3f16e379](libs/shared/src/outbound/project/trace/trace-none.test.ts#L22), [validated by lists the specs from Utopia and keeps testsCovering on Dgraph under utopia @9fd396d6](libs/shared/src/outbound/project/trace/trace-select.test.ts#L70))
5. Dispatch by kind:
   1. `specs` → `{ specs: await trace.specs() }`.
   2. `spec-summaries` → `{ summaries: await trace.specSummaries() }`.
   3. `adrs` → `{ adrs: await trace.adrs() }`.
   4. `adr-summaries` → `{ summaries: await trace.adrSummaries() }`.
   5. `callers` → `{ callers: await trace.callers(symbol, direction) }`, `400` without `?symbol=`.
   6. **path-required gate** — if `!filePath`, write
      `400 { error: "path query param required" }` and return. This runs after
      the no-path kinds, so `graph`/`document`/`source`/`ring` reach it.
   7. `graph` → `await trace.graph(filePath)`.
   8. `document` → `await trace.document(filePath)`.
   9. `ring` → `await trace.ring(filePath)`.
   10. default (`source`) → `{ source: await trace.source(filePath) }`.
6. Any thrown error (including `NoGraphTrace` refusing when
   `LORE_DGRAPH_HTTP` is unset) is caught → write
   `500 { error: <message> }`.

The handler never touches `_pool` directly — all reads go through `project.trace`.

## Output

| Condition | Status | Body |
|-----------|--------|------|
| Unknown kind / malformed URL | 404 | `{ "error": "not found" }` |
| `graph`/`document`/`source`/`ring` without `?path=` | 400 | `{ "error": "path query param required" }` |
| Graph read (live Dgraph) | 200 | per-kind body above |
| Dgraph unset → stub throws / query error | 500 | `{ "error": "<message>" }` |
| No bearer token | 401 | `{ "error": "unauthorized" }` (dispatcher) |

## Dependencies & side effects

- Handler `handleTraceRoute`; `projectFor` (`project-boot.ts`) →
  `createProject` → `DgraphTrace` adapter (`shared/src/project/trace/`).
- Dgraph via `LORE_DGRAPH_HTTP`; Postgres pool via `getPool()` (Project
  composition).
- Env: `LORE_DGRAPH_HTTP`, `LORE_TRACE_BACKEND`; `LORE_INGEST_TOKEN` (legacy auth).
- Read-only; no fan-out.

## Acceptance Criteria

An unknown trace kind is rejected with 404 `{ error: "not found" }`. ([validated by `trace.test.ts@7e340205`](apps/lore-api/src/transport/routes/trace/trace.test.ts#L27))

A matched trace kind passes the read-scope auth gate (no 401/403). ([validated by `trace.test.ts@d10579e4`](apps/lore-api/src/transport/routes/trace/trace.test.ts#L40))

A `?path=` query longer than the length bound is rejected with 400. ([validated by `trace.test.ts@76c916f9`](apps/lore-api/src/transport/routes/trace/trace.test.ts#L47))

The `graph`/`document`/`source`/`ring` `400 "path query param required"` gate is reached
only after a successful `projectFor`; the unit harness reaches it by seeding
the server-core pool singleton so `projectFor` resolves against the no-op
Dgraph stub. ([validated by `dispatches specs and surfaces the no-op Dgraph failure as 500` @8e172adf](apps/lore-api/src/transport/routes/trace/trace.test.ts#L98), [`dispatches spec-summaries and surfaces the no-op Dgraph failure as 500` @f5fe8303](apps/lore-api/src/transport/routes/trace/trace.test.ts#L105), [`dispatches adrs and surfaces the no-op Dgraph failure as 500` @046a7608](apps/lore-api/src/transport/routes/trace/trace.test.ts#L112), [`dispatches adr-summaries and surfaces the no-op Dgraph failure as 500` @47a368aa](apps/lore-api/src/transport/routes/trace/trace.test.ts#L119), [validated by dispatches graph with a path and surfaces the no-op Dgraph failure as 500 @40a3df1c](apps/lore-api/src/transport/routes/trace/trace.test.ts#L126), [`returns 400 when document is requested without a path` @177fbdda](apps/lore-api/src/transport/routes/trace/trace.test.ts#L136), [`dispatches document with a path and surfaces the no-op Dgraph failure as 500` @bfb59eea](apps/lore-api/src/transport/routes/trace/trace.test.ts#L143), [`returns 400 when ring is requested without a path` @0fd77393](apps/lore-api/src/transport/routes/trace/trace.test.ts#L153), [`dispatches ring with a path and surfaces the no-op Dgraph failure as 500` @227d8c7f](apps/lore-api/src/transport/routes/trace/trace.test.ts#L160), [`returns 400 when source is requested without a path` @493e267b](apps/lore-api/src/transport/routes/trace/trace.test.ts#L167), [`dispatches source (the default kind) with a path and surfaces the no-op Dgraph failure as 500` @fa6fae17](apps/lore-api/src/transport/routes/trace/trace.test.ts#L174))

`GET /trace/graph` without a `?path=` query returns `400` to refuse an unbounded read of the whole repository, and forwards `?path=` to `trace.graph(filePath)`; the web UI's `fetchTraceGraph` and `RepoGraphPage` request the bounded graph for the selected or first spec with `?path=`. ([validated by returns 400 to refuse an unbounded read of a whole repository @2b7c6a79](apps/lore-api/src/transport/routes/trace/trace-graph.acceptance.test.ts#L35), [validated by forwards the requested path to trace.graph @ae45f813](apps/lore-api/src/transport/routes/trace/trace-graph.acceptance.test.ts#L45), [validated by requests the spec's bounded force-graph via ?path= and falls back to an empty graph @9ff6ce5a](apps/web-ui/src/lib/trace-api.test.ts#L13), [validated by fetches the first spec's bounded graph when no path query param is given @b028eaa5](apps/web-ui/src/app/repos/[owner]/[repo]/graph/page.test.tsx#L34), [validated by fetches the requested spec's bounded graph when path matches a repo spec @69b2a9ae](apps/web-ui/src/app/repos/[owner]/[repo]/graph/page.test.tsx#L54), [validated by renders the empty state without calling fetchTraceGraph when the repo has no specs @07921e3a](apps/web-ui/src/app/repos/[owner]/[repo]/graph/page.test.tsx#L74), [validated by passes search queries and reset signals to SpecGraphD3 and clears the saved layout @a4b78b1d](apps/web-ui/src/app/repos/[owner]/[repo]/graph/GraphView.test.tsx#L31))

*(Still untested: the `specs`/`adrs`/`graph`/`document`/`ring` success bodies need a populated graph via a live Dgraph.)*

## Out of Scope

- The `TraceDocument` / `SpecGraph` / `SpecRing` projection shapes and the
  byte-exact `source` reassembly — owned by `shared/src/spec-trace/` and the
  `DgraphTrace` adapter.
- The cross-repo global spec list — owned by [`global-trace-specs`](../global-trace-specs/spec.md).
- The deferred Dgraph projection that populates the graph.
