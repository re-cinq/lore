# Feature Specification: POST /api/onboard

| Field      | Value                                          |
|------------|------------------------------------------------|
| Feature    | Onboard repo HTTP route                         |
| Status     | In Progress                                     |
| Created    | 2026-06-10                                      |
| Owner      | Platform Engineering                           |
| Route      | `POST /api/onboard`                            |
| Auth scope | `admin`                                         |
| Module     | `mcp-server/src/api/routes/ingest.ts` (`handleOnboard`) |

POST /api/onboard brings a repo into Lore: it registers a lore.repos row and queues the onboard task whose ticket the `onboard` assembly line implements into one bootstrap PR (workflows, templates, AGENTS.md, ADRs, spec).

## Problem Statement

Bringing a repo into Lore is a privileged, side-effecting operation: it queues
the task that enrols the repo and opens the one PR adding `AGENTS.md`, ADRs, a
PR template, and CI workflows, and registers the repo so merge-time ingestion
reaches it. Because it writes to
an external repo and creates a `lore.repos` row, it must be gated behind the
strongest token scope. This route is the HTTP surface the `/onboard` UI and the
`lore_onboard_repo` MCP tool call.

It is also where duplicate onboarding is stopped. A fully onboarded repo used to
collect duplicate onboard tasks, each filing its own GitHub Issue and racing its
own PR (issue #968), because no entry point consulted
`lore.repos.onboarding_pr_merged` before writing.

## Interface

- **Method + path**: `POST /api/onboard`
- **Auth**: bearer token with `admin` scope. `getRequiredScope` maps the
  `/api/onboard` prefix → `admin` in `ROUTE_SCOPES`. Missing bearer → 401;
  non-admin token → 403 (dispatcher).
- **Repository level** *(changed 2026-12-07, #4341)*: a signed-in person needs
  `write` on the repository for its first onboarding, and `admin` for a
  repository whose onboarding pull request has merged, whatever `reonboard`
  says. The route declares `write`; the `admin` question is asked inside the
  transaction that creates the task. The statements and their tests are
  FR-004 and FR-697 to FR-700 of
  [`specs/github-decides-repo-access/spec.md`](../../github-decides-repo-access/spec.md).

### Request

JSON body:

| Field | Type | Required | Default | Notes |
|-------|------|----------|---------|-------|
| `repo` | string | yes | — | Must be `owner/name` — validated by an `includes("/")` check. |
| `reonboard` | boolean | no | `false` | Hand-triggered UPDATE of an already-onboarded repo's setup (4-ux-repo-onboarding FR-2.11): the task carries the update ticket, and the one run refreshes Lore's own files, adds what is newly required, and opens one PR or none. Waives only the already-onboarded block — never the in-flight or open-PR one. |

### Response

| Status | Body |
|--------|------|
| 200 | The `onboardRepo` result object. |
| 400 | `{ "error": "required: repo (owner/name format)" }` |
| 409 | `{ "blocked": "in-flight" \| "already-onboarded" \| "pr-open", "error": "<reason>", "task_id": "<in-flight task or null>" }` |
| 500 | `{ "error": "<err.message>" }` |
| 503 | `{ "error": "database not available" }` (pool is null). |

## Behavior

1. If `pool` is null → 503 `{ error: "database not available" }`; return.
2. Read the raw body via `readBody`.
3. `JSON.parse(body)` inside a try; failures caught at step 6.
4. Destructure `{ repo }`. If `repo` is falsy **or** `!repo.includes("/")` → 400
   with the verbatim required-fields error; return.
5. `await onboardRepo(pool, repo, { reonboard })`
   ([feature](../../../apps/lore-api/src/work/repo/repo-onboard.ts)); a result
   carrying `blocked` is a conflict with existing state rather than a failure, so
   write 409 with it — otherwise write 200 with the result.
6. **Catch** — log `[onboard] API error: <message>` and write 500
   `{ error: err.message }`.

### Duplicate guard

`onboardRepo` runs the state read and the writes in one transaction holding
`pg_advisory_xact_lock(hashtext("lore.onboard:<repo>"))`, so concurrent
submissions serialize and the later one sees the earlier one's task. ([validated by takes the per-repo advisory lock before reading the guard state @75455f9c](apps/lore-api/src/work/repo/repo-onboard.test.ts#L99))

Inside the lock the shared `decideOnboard`
([guard](../../../libs/shared/src/work/onboard-guard.ts)) refuses a submission whose
repo already has an onboard task in flight, has merged its onboarding PR, or has
one still open. ([validated by blocks an already-onboarded repo without creating a task @2a9fb9be](apps/lore-api/src/work/repo/repo-onboard.test.ts#L166), [`blocks a repo with an onboard task in flight and names that task` @9cd7ce0e](apps/lore-api/src/work/repo/repo-onboard.test.ts#L177))

The `pr-open` block is self-healing: `lore.repos.onboarding_pr_url` is set when the
onboarding PR opens and cleared by the Floor's merge-check when that PR is closed
without merging, so a rejected onboarding does not refuse the repo forever. ([validated by nulls the onboarding PR url by row id when that PR closed unmerged @6a9b140a](libs/shared/src/outbound/project/settings/settings-pg.test.ts#L95))

The web-ui onboard form and the repo-page re-onboard button take the same lock
through their own mirror of the guard, which decides identically.

## Output

- **Success**: 200, body = the `onboardRepo` result. Its `webhook` is present
  for an Update setup, whose request sets the webhook, and absent for a first
  onboarding, whose `enrol` station sets it (FR-703 of the access spec).
- **Validation failure**: 400, `{ error: "required: repo (owner/name format)" }`.
- **Duplicate submission**: 409, `{ blocked, error, task_id }`. ([validated by returns 409 with the reason when the guard blocks the submission @2fe0ca9a](apps/lore-api/src/transport/routes/repos/onboard.test.ts#L62))
- **Engine / parse error**: 500, `{ error: "<message>" }`.
- **No DB**: 503, `{ error: "database not available" }`.
- **Refused level**: 403, `{ error: "repository not allowed" }`: a person
  below `write`, or below `admin` on a repository whose onboarding pull request
  has merged. Nothing is created.
- **No repository id from GitHub** *(added 2026-12-07, #4341)*: 503 for a
  first onboarding, which creates no row and no task (FR-700 of the access
  spec).
- **No external floor**: 503, `{ error: "onboarding needs the external floor, and this deployment has none" }`. ([validated by returns 503 with the reason when onboarding is refused for lack of a floor @58c70732](apps/lore-api/src/transport/routes/repos/onboard.test.ts#L83))

## Dependencies & side effects

- `onboardRepo` (`features/repo/repo-onboard.ts`) — inspects the repo, opens a
  bootstrap PR, inserts/updates `lore.repos`. (GitHub API + DB writes.)
- Auth env `LORE_INGEST_TOKEN`, `pipeline.api_tokens` (dispatcher).

## Acceptance Criteria

A null pool returns 503 before any parsing. ([validated by returns 503 when pool is null @254c21f5](apps/lore-api/src/transport/routes/repos/onboard.test.ts#L43))

A repo without a slash returns 400. ([validated by returns 400 when repo is missing or malformed @235fb534](apps/lore-api/src/transport/routes/repos/onboard.test.ts#L49))

A valid repo returns 200 with the onboard result. ([validated by returns 200 with the onboard result @9bc855dd](apps/lore-api/src/transport/routes/repos/onboard.test.ts#L55))

A guard-blocked submission returns 409 carrying the reason, and `reonboard` is passed through to `onboardRepo`. ([validated by returns 409 with the reason when the guard blocks the submission @2fe0ca9a](apps/lore-api/src/transport/routes/repos/onboard.test.ts#L62), [`passes reonboard through to onboardRepo` @89921e6f](apps/lore-api/src/transport/routes/repos/onboard.test.ts#L74))

A throwing `onboardRepo` returns 500. ([validated by returns 500 when onboardRepo throws @2a2b40ba](apps/lore-api/src/transport/routes/repos/onboard.test.ts#L95))

The route is registered as an exact `POST /api/onboard` match. ([implemented by](../../../apps/lore-api/src/app/build-server.ts), [implemented by @f6063403](../../../apps/lore-api/src/transport/routes/repos/onboard.ts#L22))

`onboardRepo` ensures the Lore webhook (the public `/api/events` hook URL, served by lore-api) for the onboarded repo and returns the ensure outcome under `webhook` in its result; onboarding still completes (returning `repo_id` + `task_id`) when the ensure is skipped. ([validated by repo-onboard.test.ts:67 @9c3abe82](apps/lore-api/src/work/repo/repo-onboard.test.ts#L67), [`repo-onboard.test.ts@47858ce4`](apps/lore-api/src/work/repo/repo-onboard.test.ts#L84))

`onboardRepo` takes the per-repo advisory lock before reading the guard state and gives the task the onboarding TICKET body (`onboardTicketBody`, `libs/shared/src/work/onboard-content.ts`) rather than the bare repo name — the description becomes the Issue the `onboard` line implements, so it must carry every file owed and every rule. ([validated by takes the per-repo advisory lock before reading the guard state @75455f9c](apps/lore-api/src/work/repo/repo-onboard.test.ts#L99), [validated by sends the onboarding ticket body instead of the bare repo name @509773b3](apps/lore-api/src/work/repo/repo-onboard.test.ts#L135))

`onboardRepo` creates no task and skips the webhook ensure for an already-onboarded repo. ([validated by blocks an already-onboarded repo without creating a task @2a9fb9be](apps/lore-api/src/work/repo/repo-onboard.test.ts#L166))

It blocks a repo with an onboard task in flight while naming that task. ([validated by blocks a repo with an onboard task in flight and names that task @9cd7ce0e](apps/lore-api/src/work/repo/repo-onboard.test.ts#L177))

It blocks a repo whose onboarding PR is still open while naming the PR. ([validated by blocks a repo whose onboarding PR is still open @78535987](apps/lore-api/src/work/repo/repo-onboard.test.ts#L188))

The onboarding guard blocks `re-cinq/lore` outright because it is the source of the templates. ([validated by @ff4c4158](libs/shared/src/work/onboard-guard.test.ts#L17))

A `reonboard` submission is queued for an already-onboarded repo but still refused while an onboard task is in flight. ([validated by creates a task for an onboarded repo when reonboard is requested @560c9dc7](apps/lore-api/src/work/repo/repo-onboard.test.ts#L223), [`still blocks reonboard while an onboard task is in flight` @36e7cd39](apps/lore-api/src/work/repo/repo-onboard.test.ts#L277))

`reonboard` waives only the already-onboarded block; a repo whose onboarding PR is still open is refused, because a repair pass there would put a second agent on scaffolding the first one is still writing. ([validated by blocks reonboard while the onboarding PR is still open @fc21ce39](apps/lore-api/src/work/repo/repo-onboard.test.ts#L205))

`onboardRepo` takes one pooled connection and commits both the onboard task and the `lore.repos` row inside the single transaction that holds the lock — a second connection for the task would deadlock the pool once concurrent submissions reach its size, and a task committed outside the transaction would survive the rollback and then block every retry as in-flight. A failing write rolls back, creates nothing, and skips the webhook ensure. ([validated by commits the task and the repos row on the one locked connection @727a6be2](apps/lore-api/src/work/repo/repo-onboard.test.ts#L120), [`rolls back and creates nothing when a write fails` @3151ac93](apps/lore-api/src/work/repo/repo-onboard.test.ts#L152))

Onboard tasks are created only here: `POST /api/task` creates no task of any type (since 2026-10-02 it only acts on an existing one). ([validated by creates nothing for a body that names neither a task nor a type @59811ed1](apps/lore-api/src/transport/routes/tasks/task-post.test.ts#L239))

### What the route no longer does

*(2026-09-17)* The route used to export `fetchRepoContext` (a top-level tree
plus a few sampled files handed to an in-process drafting pass) and a
`checkOnboardingPRs` poll that queued an initial-ingestion task on merge. Both
are gone: the `onboard` line's pod reads the repository itself, and the merged
workflows ingest on their own push run.

## Out of Scope

- The enrolment and bootstrap-PR internals (`handleOnboard` on the Floor, the `onboard` assembly line).
- Nightly ingestion scheduling.
- Bearer-token validation mechanics (owned by `auth.ts`).
