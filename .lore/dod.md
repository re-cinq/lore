# Definition of Done

> T031: The Step 3 release keeps the OAuth App for rollback
>
> - FR-147: The release of the upgrade keeps the OAuth App's client id and secret
> - FR-148: After a rollback from the release of the upgrade, the older release signs people in through the OAuth App
> - lore-api is stopped for the Step 3 upgrade and for a rollback from it

**Strategy: `direct`** — The install values, Helm templates, `runUpgradeCheck`, chart-render harnesses, and `docs/install/README.md` all exist directly in the tree, so the acceptance tests exercise those real entry points without scaffolding or doubles.

`helm` is not installed in this pod, so the `helm template` assertions added to `scripts/ci/package-install-chart.sh` and `scripts/check-lore-platform-render.sh` are verified by CI's `Infra validation` workflow (`.github/workflows/helm-render.yml`, jobs `install-chart-package` and `lore-platform-render`); the Vitest acceptance suite runs locally and fails red on the missing upgrade section in `docs/install/README.md`.

## Done when these pass

- [x] **keeps secrets.githubOAuth beside secrets.githubApp in deploy/install/values.yaml and wires GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET on lore-api beside the Step 3 App client** — proves FR-147 holds in `deploy/install/values.yaml`, `deploy/install/templates/secrets.yaml`, and `deploy/chart/charts/lore-api-helm/templates/deployment.yaml`
  `apps/lore-api/src/work/auth/step3-oauth-rollback.acceptance.test.ts`

- [ ] **lore-api sets GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET from lore-github-oauth next to the Step 3 App settings (FR-147)** — renders the packaged `deploy/install` chart and the `lore-platform` umbrella chart with install values via `helm template`
  `scripts/ci/package-install-chart.sh`
  `scripts/check-lore-platform-render.sh`

- [x] **keeps secrets.githubOAuth in deploy/install/values.yaml and requires GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET in runUpgradeCheck so an older release rolled back to finds them** — proves FR-148 holds so an older release rolled back to still receives both OAuth settings
  `apps/lore-api/src/work/auth/step3-oauth-rollback.acceptance.test.ts`

- [x] **documents in docs/install/README.md that lore-api is stopped while the Step 3 upgrade cleanup runs, as the rollback section already does** — fails today because `docs/install/README.md` has no upgrade section stating `lore-api` is stopped while upgrade cleanup runs
  `apps/lore-api/src/work/auth/step3-oauth-rollback.acceptance.test.ts`

## Facets

- [x] Add an upgrade section to `docs/install/README.md` stating that `lore-api` is stopped while the Step 3 upgrade cleanup runs (matching the rollback section and spec line 382).
- [x] Keep FR-147 and FR-148 behaviour unchanged (`secrets.githubOAuth`, `lore-api` Deployment OAuth env vars, and `runUpgradeCheck` requiring both OAuth settings).

## Out of scope

- Removing any OAuth setting (FR-149 and FR-150 moved to #522).
- Changing existing Helm template wiring or `runUpgradeCheck` behaviour where the claim already holds.
