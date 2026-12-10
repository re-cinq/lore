# Feature Specification: GET /api/repo-status

| Field      | Value                                          |
|------------|------------------------------------------------|
| Feature    | Repo status HTTP route                          |
| Status     | In Progress                                     |
| Created    | 2026-06-10                                      |
| Owner      | Platform Engineering                           |
| Route      | `GET /api/repo-status`                         |
| Auth scope | `read`                                          |
| Module     | `mcp-server/src/api/routes/health.ts` (`handleRepoStatus`) |

GET /api/repo-status returns a repo's onboarding state, in-flight and PR-ready task counts, memory total, auto-review flag, and context-staleness in one read for the statusline and UI, always degrading to 200 rather than erroring.

## Problem Statement

The statusline, the `lore_assemble_context` freshness warning, and the UI need a cheap
read that answers: is this repo onboarded, how many tasks are in flight, how many
PRs are awaiting a human, how many memories exist, is auto-review on, and is the
ingested context stale (>7 days). One endpoint returns all of it, degrading
gracefully (never 5xx) so a missing repo or a transient DB error still renders a
usable statusline.

## Interface

- **Method + path**: `GET /api/repo-status`
- **Auth**: bearer token with `read` scope. `getRequiredScope` maps the
  `/api/repo-status` prefix → `read`. Missing bearer → 401; insufficient scope →
  403 (dispatcher).

### Request — query params

| Param | Type | Required | Default | Notes |
|-------|------|----------|---------|-------|
| `repo` | string | no | — | `owner/name`. Absent (or null pool) → `{ onboarded: false }`. |

### Response

Always `200` JSON. Shape depends on the branch.

| Branch | Body |
|--------|------|
| no repo or no pool | `{ "onboarded": false }` |
| repo not in `lore.repos` | `{ "onboarded": false, "repo": "<repo>" }` |
| onboarded | `{ onboarded: true, repo, running, pr_ready, memories, auto_review, last_ingested_at, stale }` |
| query error | `{ "onboarded": false, "error": "<message>" }` |

## Behavior

1. Parse `req.url` with base `http://${req.headers.host}`; read `repo`. Log
   `[repo-status] repo=<repo> dbPoolRef=<bool>`.
2. If `repo` is falsy **or** `pool` is null → 200 `{ onboarded: false }`; return.
3. **Repo lookup** — `SELECT settings, last_ingested_at FROM lore.repos WHERE
   full_name = $1`. Zero rows → 200 `{ onboarded: false, repo }`; return.
4. `settings = rows[0].settings || {}`; `lastIngested = rows[0].last_ingested_at
   || null`.
5. Three count queries (run sequentially):
   - `running` ← `count(*) FROM pipeline.tasks WHERE target_repo = $1 AND status = 'running'`
   - `pr_ready` ← `count(*) … WHERE target_repo = $1 AND status IN ('pr-created','review')`
   - `memories` ← `count(*) FROM memory.memories WHERE is_deleted = false`
6. `stale = !lastIngested || (now − lastIngested) > 7·86400000` ms.
7. Write 200 `{ onboarded: true, repo, running, pr_ready, memories,
   auto_review: settings.auto_review === true, last_ingested_at: lastIngested,
   stale }` — counts coerced via `Number(rows[0]?.c || 0)`.
8. **Catch** — log `[repo-status] Error: <message>` and write 200
   `{ onboarded: false, error: err.message }`.

## Output

- **Onboarded**: 200 with the full stats object (counts numeric, `auto_review`
  strict-equality boolean, `stale` boolean).
- **Not onboarded / no input**: 200 `{ onboarded: false[, repo] }`.
- **DB error**: 200 `{ onboarded: false, error: "<message>" }` — never 5xx.

## Dependencies & side effects

- DB reads only: `lore.repos`, `pipeline.tasks`, `memory.memories`.
- Auth env `LORE_INGEST_TOKEN`, `pipeline.api_tokens` (dispatcher).
- No writes; no fan-out.

## Acceptance Criteria

With no database pool the route refuses the shared token with 503. ([validated by `refuses the shared token with 503 when pool is null` @a806b33c](apps/lore-api/src/transport/routes/repos/repo-status.test.ts#L24))

A missing `repo` param returns `{ onboarded: false }`. ([validated by `returns onboarded:false when no repo param` @fc3e8cb2](apps/lore-api/src/transport/routes/repos/repo-status.test.ts#L30))

A repo absent from `lore.repos` returns `{ onboarded: false, repo }`. ([validated by `returns onboarded:false with repo when repo not in DB` @3a4b8e1b](apps/lore-api/src/transport/routes/repos/repo-status.test.ts#L36))

A fresh onboarded repo returns numeric counts, `auto_review`, and `stale: false`. ([validated by `returns full stats with stale=false for a fresh repo` @1ede63c7](apps/lore-api/src/transport/routes/repos/repo-status.test.ts#L45))

A null `last_ingested_at` marks `stale: true`. ([validated by `marks stale=true when last_ingested_at is null` @e1ce31fc](apps/lore-api/src/transport/routes/repos/repo-status.test.ts#L70))

Null settings and missing count rows coerce to defaults (counts 0, `auto_review` false). ([validated by `handles null settings and count rows missing` @e18557af](apps/lore-api/src/transport/routes/repos/repo-status.test.ts#L89))

A throwing query returns `{ onboarded: false, error }` with status 200. ([validated by `returns onboarded:false with error when a query throws` @41061d10](apps/lore-api/src/transport/routes/repos/repo-status.test.ts#L110))

A `repo` param that is not `owner/name` is rejected with 400. ([validated by `repo-status.test.ts@777eaa55`](apps/lore-api/src/transport/routes/repos/repo-status.test.ts#L119))

The route counts against the `default` rate bucket, each request counted exactly once: the 200th passes and the 201st trips 429. ([validated by `rate-limit.test.ts@d30de75a`](apps/lore-api/src/transport/http/rate-limit.test.ts#L103))

The route is registered as a `GET /api/repo-status` prefix match. ([implemented by @f7fc50e1](../../../apps/lore-api/src/app/build-server.ts#L90), [implemented by @06de89a2](../../../apps/lore-api/src/transport/routes/repos/repo-status.ts#L13))

## Last webhook from GitHub

- *(added 2026-11-28, re-cinq/lore-security#3290)* The onboarded body carries `last_webhook_at`, the time of the newest `github` event for the repository, or null when none arrived. ([validated by answers last_webhook_at 2026-11-27T10:00:00.000Z, the newest github event of re-cinq/lore @217dcb30](../../../apps/lore-api/src/transport/routes/repos/repo-status.test.ts#L126))
- *(added 2026-11-28, re-cinq/lore-security#3290)* The repository page's header shows it as "Last webhook from GitHub: <age>", or "No webhook from GitHub yet", with a link to the repository's webhook settings (`<host>/<owner>/<repo>/settings/hooks`), whose Recent Deliveries say why GitHub could not reach Lore; the link stands as a fact of its own, after the same dot that parts the header's other facts. ([validated by draws a middle dot that screen readers skip](../../../apps/web-ui/src/app/repos/[owner]/[repo]/FactSeparator.test.tsx), [validated by says no webhook from GitHub yet and links the recent deliveries when none arrived @f2e5f60f](../../../apps/web-ui/src/app/repos/[owner]/[repo]/WebhookFact.test.tsx#L7), [validated by says the last webhook from GitHub arrived 3 hours ago @37e1b7ec](../../../apps/web-ui/src/app/repos/[owner]/[repo]/WebhookFact.test.tsx#L25), [validated by shows no webhook from GitHub yet with a link to re-cinq/lore's webhook settings when none arrived @d514a8a0](../../../apps/web-ui/src/app/repos/[owner]/[repo]/RepoHeader.test.tsx#L103))

## Out of Scope

- The `/healthz` handler (same module, separate route, separate spec).
- Statusline rendering of the `stale` flag.
- Bearer-token validation mechanics (owned by `auth.ts`).
