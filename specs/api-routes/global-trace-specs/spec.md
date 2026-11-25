# Feature Specification: GET /api/trace/specs and GET /api/trace/adrs

| Field      | Value                                                  |
|------------|--------------------------------------------------------|
| Feature    | Global cross-repo doc list routes (specs + ADRs)       |
| Status     | In Progress                                            |
| Created    | 2026-06-10                                             |
| Owner      | Platform Engineering                                   |
| Route      | `GET /api/trace/specs`, `GET /api/trace/adrs`          |
| Auth scope | `read` (default)                                       |
| Module     | `mcp-server/src/api/routes/trace.ts`                   |

GET /api/trace/specs lists every spec document across all repos for the global spec viewer, read through the trace port `LORE_TRACE_BACKEND` selects and failing soft to an empty list when no graph is configured; GET /api/trace/adrs is its ADR twin, backing the global ADR viewer the same way.

## Problem Statement

The global spec viewer needs every spec document across **all** repos, not just
one. This is a cross-repo read, so it does not go through the per-repo `Project`
facade; it reads the list of all spec documents through the trace port
lore-api composes for itself, the same port and the same `LORE_TRACE_BACKEND`
choice a `Project` gets ([utopia-graph-mirror](../../utopia-graph-mirror/spec.md) FR21.6).
Like the per-repo trace reads, it must fail soft to an empty list when Dgraph
is unconfigured (the shared-server default) so the UI renders an empty viewer
rather than an error.

## Interface

- **Method + path**: `GET /api/trace/specs`
  (regex `^/api/trace/specs(\?|$)`).
  Implemented by the [route registration](../../../apps/lore-api/src/app/build-server.ts)
  dispatching to the [`handleGlobalTraceSpecs` handler](../../../apps/lore-api/src/transport/routes/trace/trace-specs.ts).
- **Auth scope**: `read` (the default — no `SCOPE_OVERRIDES` or `ROUTE_SCOPES`
  entry matches `/api/trace/specs`).
- **Rate bucket**: `default` (200/min).
- **Query/body**: none.

### Response

`200 application/json` `{ specs: Array<{ repo: string; filePath: string }> }`
(empty array when Dgraph is unconfigured).

`500 application/json` `{ error: string }` on a Dgraph query error.

## Behavior

1. Dispatcher gates: rate-limit (`default`), then bearer auth —
   `getRequiredScope("/api/trace/specs")` returns `read`. Missing token → 401;
   insufficient scope → 403.
2. `graphlessTrace("lore-api", getPool)` — `DgraphTrace` when `LORE_DGRAPH_HTTP`
   is set, else `NoGraphTrace`, under the backend `LORE_TRACE_BACKEND` names.
3. `await trace.allSpecs()` — Dgraph's cross-repo DQL query, or under `utopia`
   Lore's record of the documents it mirrored, each `{ repo, filePath, status }`;
   `NoGraphTrace` answers `[]` (fail-soft, no error). Write `200 { specs }`.
4. A thrown query error is caught → write `500 { error: <message> }`.

The pool is read only under `utopia` or `both`, for Lore's record of what it mirrored.

## Output

| Condition | Status | Body |
|-----------|--------|------|
| Dgraph unset | 200 | `{ "specs": [] }` |
| Dgraph hit (live) | 200 | `{ "specs": [{ repo, filePath }, …] }` |
| Dgraph query error | 500 | `{ "error": "<message>" }` |
| No bearer token | 401 | `{ "error": "unauthorized" }` (dispatcher) |
| Token lacks `read` | 403 | `{ "error": "insufficient scope" }` (dispatcher) |

## Dependencies & side effects

- Handler `handleGlobalTraceSpecs`.
- `@re-cinq/lore-shared`: `graphlessTrace`, the trace port's `allSpecs` / `allAdrs`.
- Dgraph via `LORE_DGRAPH_HTTP` (absent → fail-soft empty list).
- Env: `LORE_DGRAPH_HTTP`, `LORE_TRACE_BACKEND`; `LORE_INGEST_TOKEN` (legacy auth).
- Read-only; no fan-out, no DB write.

## Acceptance Criteria

With Dgraph unconfigured, the route fails soft to `200 { specs: [] }` — never a
500. ([validated by `returns 200 with an empty specs list when Dgraph is not configured` @ca61d31d](apps/lore-api/src/transport/routes/trace/trace.test.ts#L68))

A request without a bearer token is rejected with 401 before the handler runs.
([validated by `returns 401 for the org-wide spec list without a bearer token` @ce735b27](apps/lore-api/src/transport/routes/trace/trace.test.ts#L75))

The route returns `200 { specs }` from the `allSpecs` read of lore-api's trace
port, each entry carrying its lifecycle `status` pill (`null` when the document
has none). ([validated by returns the cross-repo spec list from the lore-api trace port @3ee261b9](apps/lore-api/src/transport/routes/trace/trace-specs.test.ts#L36))

A thrown trace read is caught and returned as `500 { error: <message> }`. ([validated by returns 500 when the trace read throws @c51e99ba](apps/lore-api/src/transport/routes/trace/trace-specs.test.ts#L54))

`GET /api/trace/adrs` mirrors both branches for ADRs: it returns `200 { adrs }`
from the port's `allAdrs` with the same per-entry `status` pill, and a thrown
trace read is caught and returned as `500 { error: <message> }`. ([validated by returns the cross-repo ADR list from the lore-api trace port @fc38c39b](apps/lore-api/src/transport/routes/trace/trace-adrs.test.ts#L36), [validated by returns 500 when the trace read throws @c51e99ba](apps/lore-api/src/transport/routes/trace/trace-adrs.test.ts#L54))

The live cross-repo DQL contents of `listAllSpecDocuments` are exercised only
against a populated Dgraph. *(untested: the query itself needs `LORE_DGRAPH_HTTP`
pointed at a populated Dgraph; the route seam mocks the client.)*

## Out of Scope

- The `listAllSpecDocuments` / `listAllAdrDocuments` cross-repo DQL behind `DgraphTrace`, and the Utopia adapter's lists — owned by [utopia-graph-mirror](../../utopia-graph-mirror/spec.md) FR21.3.
- Per-repo trace reads — owned by [`repo-trace`](../repo-trace/spec.md).
- The deferred Dgraph projection that populates the graph.
