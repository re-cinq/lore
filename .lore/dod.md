# Definition of Done

> A person who cannot read a repository gets none of its rows from a route that takes the repository in a query or whose answer spans repositories.

**Strategy: `direct`** — Every query-parameter and `SPANS_REPOS` route already runs behind `registerRepoGuard` (`apps/lore-api/src/transport/http/repo-guard.ts`), which exposes `readableReposOf(request)`, so acceptance tests in `apps/lore-api/src/integration-tests/repo-read-scoping.acceptance.test.ts` call the real routes directly against Postgres and Dgraph and fail today wherever a handler omits `readableReposOf(request)`. The red bar is CI's to show because this pod has no PostgreSQL or Dgraph server (`localhost:5432` ECONNREFUSED); CI job `integration` in `.github/workflows/test-integration.yml` runs `npx vitest run --config vitest.integration.config.ts` against migrated PostgreSQL and Dgraph.

## Done when these pass

- [ ] **returns a person with no read access to B none of B's rows from every repository-in-query route** — verifies 403 when `?repo=B` is named on any query route, and verifies zero rows of B (while preserving A's rows) when `repo` is omitted on `/api/chunks`, `/api/chunks/by-path`, `/api/search-context`, `/api/memory-search`, `/api/graph`, `/api/agent-activity`, `/api/assembly-runs`, `/api/assembly-lines`, `/api/context`, `/api/repo-status`, and `/api/floor-runs`
  `apps/lore-api/src/integration-tests/repo-read-scoping.acceptance.test.ts`

- [ ] **returns a person with no read access to B none of B's rows from every route whose answer spans repositories** — verifies zero rows, counts, or spend attributed to B (while preserving A's) across `/api/repos`, `/api/inbox`, `/api/tasks`, `/api/task-stats`, `/api/analytics`, `/api/analytics-overview`, `/api/analytics/spend-window`, `/api/episodes`, `/api/memories`, `/api/graph-browse`, `/api/trace/specs`, and `/api/trace/adrs`
  `apps/lore-api/src/integration-tests/repo-read-scoping.acceptance.test.ts`

## Facets

- [x] Filter `GET /api/chunks/by-path` (`chunks-browse.ts`) by `readableReposOf(request)` when `repo` is omitted (preserving `GET /api/chunk-types` per FR-265)
- [x] Filter `GET /api/graph` (`graph.ts` / `queryLiveGraph`) by `readableReposOf(request)` when `repo` is omitted
- [x] Filter `GET /api/agent-activity` (`task-views.ts`) task and memory CTEs by `readableReposOf(request)` when `repo` is omitted
- [x] Filter `GET /api/assembly-runs` and `/api/assembly-lines` (`assembly-lines.ts`, including `?task_id=`) by `readableReposOf(request)`
- [x] Fix `/api/chunks` 500 "multiple ORDER BY clauses not allowed" for a single-schema union (`chunk-union.ts`)
- [x] Filter `GET /api/context` (`context.ts` / `templateAssembly`) by `readableReposOf(request)` when `repo` is omitted
- [x] Filter `GET /api/floor-runs` (`floor-runs.ts`) returned `runs` by `readableReposOf(request)`
- [x] Filter `GET /api/tasks` (`list-tasks.ts`) and `GET /api/task-stats` (`task-views.ts`) by `readableReposOf(request)`
- [x] Filter `GET /api/analytics` (`analytics.ts`), `GET /api/analytics-overview` (`spend.ts`), and `GET /api/analytics/spend-window` (`spend-window.ts`) by `readableReposOf(request)`
- [x] Filter `GET /api/episodes`, `GET /api/graph-browse` (`memory-browse.ts`), and `GET /api/memories` (`memory-search-routes.ts`) by `readableReposOf(request)`
- [x] Filter `GET /api/trace/specs` (`trace-specs.ts`) and `GET /api/trace/adrs` (`trace-adrs.ts`) by `readableReposOf(request)`

## Out of scope

- `GET /api/chunk-types` without `repo` (FR-265 explicitly specifies it returns content types of every repository)
- Path/payload/record routes (`{ from: "path" | "payload" | "record" }`) covered by `repo-guard.acceptance.test.ts` and `route-levels.acceptance.test.ts`
- `POST /api/floor-runs/stream-token` and `POST /api/assembly-runs/{id}/cancel` (no repository rows returned)
