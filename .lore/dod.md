# Definition of Done

> **FR-146**: The settings page shows each App permission or webhook setting that lore-api found missing.

**Strategy: `direct`** — `checkAppAtStartup()` already runs on `buildServer`'s `onPostStart` hook and computes `missingPermissions` and `webhookUrlSet`, while `SettingsPage` and `GithubConnectSection` already load and render GitHub App status from `lore-api`. Both seams only need the findings retained in memory behind an admin-scoped `GET /api/github/app-health` route and fetched into the settings view.

## Done when these pass

- [ ] **answers checked false before the startup check runs, then returns missing_permissions and webhook_url_set once checked** — `GET /api/github/app-health` reports `checked: false` before `server.start()` runs `checkAppAtStartup()`, and `{ checked: true, missing_permissions: ["members", "secrets"], webhook_url_set: false }` once it completes.
  `apps/lore-api/src/transport/routes/github-installations/app-health.acceptance.test.ts`
- [ ] **answers webhook_url_set null when GitHub refuses the webhook probe, and checked false when no App is configured** — `GET /api/github/app-health` reports `webhook_url_set: null` when `/app/hook/config` fails, and `checked: false` when App credentials are not configured.
  `apps/lore-api/src/transport/routes/github-installations/app-health.acceptance.test.ts`
- [ ] **refuses callers without admin scope with 403** — `GET /api/github/app-health` enforces `admin` scope and rejects a `read`-scoped caller with 403.
  `apps/lore-api/src/transport/routes/github-installations/app-health.acceptance.test.ts`
- [ ] **renders a line for each missing permission and the missing webhook address when lore-api reports them** — `SettingsPage` fetches `/api/github/app-health` and `GithubConnectSection` renders `The App lacks the permission <name>` for each missing permission and `The App has no webhook address` when `webhook_url_set` is `false`.
  `apps/web-ui/src/app/settings/page.acceptance.test.tsx`
- [ ] **renders no missing-permission or webhook warnings when all required settings are present** — `SettingsPage` renders neither warning line when `missing_permissions` is empty and `webhook_url_set` is `true`.
  `apps/web-ui/src/app/settings/page.acceptance.test.tsx`
- [ ] **renders no missing-permission or webhook warnings when checked is false or webhook_url_set is unknown** — `SettingsPage` renders neither warning line when `checked` is `false` or `webhook_url_set` is `null`.
  `apps/web-ui/src/app/settings/page.acceptance.test.tsx`

## Facets

- [x] Retain the latest `AppStartupFindings | null` (and whether the startup check has run) in memory in `apps/lore-api/src/app/app-startup-checks.ts` when `checkAppAtStartup()` resolves from `build-server.ts`.
- [ ] (schema.d.ts has GithubAppHealth by hand; openapi.json path + schemas still to regenerate; route, route-list and ORG_WIDE_ROUTES done; openapi.json and schema.d.ts still to regenerate — pod could not run gen-openapi or openapi-typescript) Add `GET /api/github/app-health` (`bearerScope("admin")`, OpenAPI schema) under `apps/lore-api/src/transport/routes/github-installations/`, mount it in `route-list.ts`, add it to `ORG_WIDE_ROUTES` in `route-levels.acceptance.test.ts`, and regenerate `apps/lore-api/openapi.json` and `apps/web-ui/src/lib/api/schema.d.ts`.
- [x] Add `fetchAppHealth()` in `apps/web-ui/src/lib/api/github-installations.ts` and wire it through `apps/web-ui/src/app/settings/page.tsx` and `SettingsView.tsx` into `GithubConnectSection.tsx` to render one line per missing permission and the missing-webhook line when `checked` is true.

## Out of scope

- Persisting startup findings in PostgreSQL across restarts or polling GitHub on every request to `/api/github/app-health`.
- Re-probing GitHub on demand from the settings page or providing an action button to fix permissions/webhooks.
- Docs checklist items FR-066, FR-179, FR-181, FR-182, FR-183, FR-209, FR-217, and FR-384 in `docs/github-setup.md`.
