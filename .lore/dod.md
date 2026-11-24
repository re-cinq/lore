# Definition of Done

> Add the dedicated stations token kind in lore-api auth, enforce the FR-345 route allowlist while refusing all other routes, and add a static/runtime test scanning apps/stations/src and shared helpers for unlisted routes.

**Strategy: `direct`** — `apps/lore-api/src/transport/http/auth.ts` and `bearer-scope.ts` already separate token resolution (`resolvePrincipal`) from route authorization (`enforceAuthorization`, as used by `CI_ROUTE_REFS`), so `buildServer` provides a direct entry point for testing `LORE_STATION_TOKEN` resolution and route allowlisting.

## Done when these pass

- [x] **authenticates LORE_STATION_TOKEN as a dedicated stations token kind without LORE_INGEST_TOKEN or a database row, and rejects missing, wrong, or prefix tokens with 401** — constant-time verification of `LORE_STATION_TOKEN` as its own token kind independent of `LORE_INGEST_TOKEN` and `pipeline.api_tokens` (FR-100)
  `apps/lore-api/src/transport/http/station-token.acceptance.test.ts`

- [x] **accepts LORE_STATION_TOKEN on every route of the stations allowlist, each with the scope that route declares** — accepts `LORE_STATION_TOKEN` on `/api/plans/*`, `/api/pack/sync`, `/api/session-summary`, `/api/context`, `/api/versions`, `/api/utopia/memory`, `/api/repos/{owner}/{repo}/webhook/ensure`, `/api/repos/{owner}/{repo}/utopia/{tracker,releases,commits,backfill}`, plus the four routes `apps/stations/src` already calls directly or via `station-http.ts`: `POST /api/repos/{owner}/{repo}/ci-token`, `POST /api/repos/{owner}/{repo}/trace/overlay-drop`, `GET /api/repos/{owner}/{repo}/tickets/search`, and `GET /api/repos/{owner}/{repo}/trace/{kind}` (FR-344, FR-345)
  `apps/lore-api/src/transport/http/station-token.acceptance.test.ts`

- [x] **refuses LORE_STATION_TOKEN with 403 on every bearer-guarded route outside the stations allowlist** — walks `server.table()` and verifies every bearer-guarded route outside the allowlist returns 403 with zero DB mutations (FR-346)
  `apps/lore-api/src/transport/http/station-token.acceptance.test.ts`

- [x] **covers every lore-api route called directly or through shared helpers by apps/stations/src** — scans `apps/stations/src` (excluding `apps/stations/src/transport`) for direct `/api/` calls and `@re-cinq/lore-shared` `station-http.ts` calls (`dropOverlayOverHttp`, `searchTicketsOverHttp`, `createStationProject`) and probes every discovered route on `buildServer()` with `LORE_STATION_TOKEN` (FR-347, Assumption)
  `apps/lore-api/src/transport/http/station-token.acceptance.test.ts`

## Facets

- [x] Recognize `process.env.LORE_STATION_TOKEN` in `apps/lore-api/src/transport/http/auth.ts` via constant-time `secretEquals` as a dedicated `stations` token kind on `Principal` without consulting `LORE_INGEST_TOKEN` or `pipeline.api_tokens`.
- [x] Add `apps/lore-api/src/transport/http/station-token.ts` holding the stations route allowlist (FR-345 routes plus `POST /api/repos/{owner}/{repo}/ci-token`, `POST /api/repos/{owner}/{repo}/trace/overlay-drop`, `GET /api/repos/{owner}/{repo}/tickets/search`, and `GET /api/repos/{owner}/{repo}/trace/{kind}`) and enforce it with each route's declared scope in `bearer-scope.ts`.
- [x] Refuse the `stations` token kind with 403 on every bearer-guarded route outside the stations allowlist regardless of scope.
- [x] Keep `GET /api/context` optional relative to `POST /api/context` (stations only calls `POST /api/context`) and verify all 4 tests in `station-token.acceptance.test.ts` pass.

## Out of scope

- Changing `apps/stations/src/transport/server.ts` or courier CronJobs (`FR-348`, `FR-349`).
- Removing the `LORE_STATION_TOKEN ?? LORE_INGEST_TOKEN` fallback in `apps/stations` or `libs/shared` before Step 4 withdraws `LORE_INGEST_TOKEN` (`FR-121`).
- Adding `createStationProject` issue-CRUD routes used only as an injectable fallback in `apps/stations/src/planning/file-issues/issues.ts` (callers in `apps/stations` always pass `projectFor(repo)`).
