# Definition of Done

> Update `apps/stations/src/transport/server.ts` to accept `LORE_STATION_TOKEN`, update `deploy/chart/charts/stations-helm/templates/courier-cronjob.yaml` and `deploy/chart/charts/stations-helm/values.yaml` so courier CronJobs read the stations token Secret, and update `scripts/check-lore-platform-render.sh` to assert that only the stations Deployment and `<chart>-courier-<job>` CronJobs read the stations Secret and that the token can be rotated independently.

**Strategy: `direct`** — `buildServer()` in `apps/stations/src/transport/server.ts` already exposes the real Hapi route seam (`POST /api/stations/{name}` via `server.inject`), and `scripts/check-lore-platform-render.sh` already renders and asserts over the `lore-platform` umbrella chart and install values. The Vitest acceptance tests in `apps/stations/src/transport/server.acceptance.test.ts` fail locally today; `helm` is absent in this pod, so the red bar for `scripts/check-lore-platform-render.sh` is CI's to show in the `lore-platform-render` job of `.github/workflows/helm-render.yml` (`./scripts/check-lore-platform-render.sh`).

## Done when these pass

- [ ] **authenticates POST /api/stations/{name} with LORE_STATION_TOKEN when LORE_INGEST_TOKEN is unset** — `buildServer()` verifies `POST /api/stations/{name}` against `LORE_STATION_TOKEN` even when `LORE_INGEST_TOKEN` is unset
  `apps/stations/src/transport/server.acceptance.test.ts`

- [ ] **accepts LORE_STATION_TOKEN in place of LORE_INGEST_TOKEN and refuses LORE_INGEST_TOKEN when both are set** — `LORE_STATION_TOKEN` replaces `LORE_INGEST_TOKEN` on `/api/stations/{name}`
  `apps/stations/src/transport/server.acceptance.test.ts`

- [ ] **accepts a rotated LORE_STATION_TOKEN without changing LORE_INGEST_TOKEN** — changing `LORE_STATION_TOKEN` invalidates the previous stations token without touching `LORE_INGEST_TOKEN`
  `apps/stations/src/transport/server.acceptance.test.ts`

- [ ] **every courier CronJob reads LORE_STATION_TOKEN instead of LORE_INGEST_TOKEN (FR-348), only lore-stations and lore-stations-courier-* read the stations token Secret (FR-349), and rotating stationTokenSecret changes no other workload Secret (FR-101)** — rendered-install and rotation assertions in the umbrella chart check
  `scripts/check-lore-platform-render.sh`

## Facets

- [ ] Read `LORE_STATION_TOKEN` in `apps/stations/src/transport/server.ts` instead of `LORE_INGEST_TOKEN` for `stationsRoute` bearer verification
- [ ] Update `deploy/chart/charts/stations-helm/templates/courier-cronjob.yaml` to mount `LORE_STATION_TOKEN` from `stationTokenSecret` and pass `$LORE_STATION_TOKEN` in the bearer header instead of `LORE_INGEST_TOKEN`
- [ ] Give `stationTokenSecret` its own Secret in `deploy/chart/charts/stations-helm/values.yaml` (and `deploy/install/values.yaml` / `deploy/install/templates/secrets.yaml` if needed for the rendered install) so no other workload in the install (`lore-api`, `lore-mcp-gateway`, etc.) reads that Secret
- [ ] Run `apps/stations/src/transport/server.acceptance.test.ts` and `bash scripts/check-lore-platform-render.sh` (plus `scripts/check-charts.sh` and `scripts/ci/package-install-chart.sh` if `install/` values or secrets change) to confirm green

## Out of scope

- Wiring `LORE_STATION_TOKEN` into `lore-api-helm` or `lore-api` (handled separately; `lore-api` token verification and route allowlist were implemented in #24)
- Moving Floor-to-stations calls or non-courier callers off `lore-agent-internal-token`
- Updating external Secret Manager / Terraform configuration outside this repository
