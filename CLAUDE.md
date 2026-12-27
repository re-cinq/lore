# Lore

Shared context infrastructure for Claude Code. One install command
gives developers full org awareness — conventions, ADRs, team patterns,
PR history, and task state.

## Architecture

**Two deployables sharing a light core** (ADR-032):
- **`apps/mcp-server`** (`src/index.ts`) — the local stdio MCP adapter. Speaks
  the MCP protocol to Claude Code and proxies every data operation to the remote
  Lore API (`LORE_API_URL`). Lean install: no pg/octokit/GCS/OTel-SDK. Three core
  tools: `lore_assemble_context`, `lore_search_context`, `lore_search_memory`,
  plus pipeline delegation and 30+ tools total. Also runs
  as the shared **`lore-mcp` HTTP gateway** for agent pods: with `LORE_MCP_HTTP=1`
  it mounts the SDK's `StreamableHTTPServerTransport` (`src/server/http-transport.ts`)
  instead of stdio, and `LORE_MCP_SERVER_MODE=agent` (`build-mcp-server.ts`) omits
  the laptop-only tools. Deployed by `charts/lore-mcp-helm`
  (image `ghcr.io/re-cinq/lore-mcp`) in the `lore-api` namespace; agent recipes reach
  it via a `resources.mcp_servers` entry (ADR-030/031/032). The gateway also serves the
  **agent-skills registry** (`src/server/skills-registry.ts`) at `/skills/<name>.tar.gz`
  + `/skills/hooks/<vendor>.tar.gz` (a per-vendor hook bundle laid out relative to `$HOME`;
  `hooks/claude/.claude/settings.json` wires `guard-tests.sh`, which every vendor's bundle carries at `.lore/guard-tests.sh`, as
  the Bash `PreToolUse` guard and is also served as the flat `/skills/settings.json`;
  `hooks/gemini/.gemini/settings.json` wires the same script as a `BeforeTool` hook on
  `run_shell_command`, wrapped to report a refusal as the `{"decision":"block"}` document
  gemini-cli reads instead of an exit code; no floor agent declares `disallowed_tools`, so the guard is
  the only refusal, and a Gemini pod under `bypass` gets a policy allowing every tool from ai-agent-subsystem
  v0.11.9 itself)
  (open to every caller; bundle baked from `apps/mcp-server/agent-skills/`; a catalogue skill is asked of lore-api one at a time, `GET /api/skill-definitions/{name}`, as the pod when its `Authorization: Bearer` header holds a gateway token the floor signed, so lore-api serves that run's repository its own `.lore/skills` row over the organisation's, and as the gateway itself otherwise, which gets the organisation's row; a missing, malformed or refused token is no error, and a baked skill name cannot be replaced by a repository, `specs/repo-packs` FR-RP-15 to FR-RP-17); a pod sends its agent's model as `X-Agent-Model`, and for a catalogue skill whose model runs on another CLI (`harnessOfModel`, `libs/shared/src/domain/agents/model-harness.ts`) the registry drops the frontmatter `model:` line (`skillContentForModel`) so the skill inherits the agent's model, while everything under `/skills/verbatim/` and every baked skill is served unchanged (`specs/org-skills` FR-025/FR-026); the
  ai-agent-subsystem init fetches these into a run's `$HOME` via the recipe's
  `resources.skills` + `skills_source` (ADR-030 skills seam).
- **`apps/lore-api`** (`src/index.ts` + `src/server/http-server.ts`) — the remote
  HTTPS REST backend (`/api/*`) on GKE. Routes are organized one folder per
  endpoint under `src/api/routes/`; the DB/GitHub/GCS/tree-sitter work lives here.
  No MCP — it is a plain REST API.
- **`libs/server-core`** (`@re-cinq/lore-server-core`) — the light business logic
  both apps import (memory, context assembly, repo-detect, pipeline CRUD, the API
  proxy client, the `@opentelemetry/api` trace/metric helpers, YAML templates).

**Vector store**: PostgreSQL + pgvector via CloudNativePG on GKE.
Schema-per-team isolation. HNSW indexes for vector search, GIN for
BM25 keyword search. Hybrid search via Reciprocal Rank Fusion.
Embeddings go through the vendor-neutral `EmbeddingProvider`
(`libs/shared/src/outbound/embeddings/`), chosen by `LORE_EMBEDDING_PROVIDER`;
the adapter in use is Vertex AI text-embedding-005 (768 dimensions).

**Agents** run in pods of the external floor (ADR-049); Lore holds no Kubernetes client.

**Observability** (ADR-050): OpenTelemetry traces → Cloud Trace (lore-api only);
metrics → Prometheus text on every service's `metrics` port (:9464, `libs/shared/src/outbound/otel/`),
scraped by the cluster's kube-prometheus-stack (re-cinq/infrastructure; the chart's
ServiceMonitors are `platform.monitoring.enabled`) and shown in Grafana. Instruments are resolved lazily against the current meter provider:
one created at import, before the SDK registers, is a no-op for good.

**Task tracking**: Pipeline tasks via Lore MCP + GitHub Issues.

## Code Conventions

**TypeScript** for the MCP server. ESM modules, strict mode, ES2023
target. Zod for input validation on all MCP tools. Return errors as
text in MCP responses, never throw.

**Python** for glue scripts (lore-gen-constitution).
Keep them short (<100 lines). Handle missing tools gracefully with
clear error messages.

**Bash** for install.sh, lore-doctor, infra scripts. Must be
idempotent — safe to re-run. Prefix output with `[lore]`. Exit 0 on
success, 1 on failure.

**Changelogs**: Repos with a shipped surface must keep a `CHANGELOG.md` following Keep a Changelog 1.1.0, with an `[Unreleased]` section requiring an entry for user-visible changes (checked at PR time). This repo (Lore) keeps no root changelog; each npm package it publishes keeps its own beside its `package.json` (`libs/sdk/CHANGELOG.md`, checked by the `sdk-changelog` PR check, `scripts/ci/check-sdk-changelog.mjs`; `apps/mcp-server/CHANGELOG.md`, which no check reads yet).

**Helm charts** for K8s deployments. All five service workloads ship as
ONE umbrella chart, `lore-platform` (vendoring
lore-api/lore-mcp/stations/ui/lore-db subcharts under `charts/`); Argo CD on the
internal cluster deploys it from `deploy/clusters/internal-cluster.values.yaml`.
Every service has a `build-*.yml` workflow that builds its image and records the
short SHA in that values file via `scripts/ci/bump-image-tag.sh`; chart values
read `tag: latest` only as a never-used default. A `vX.Y.Z` tag on main runs `.github/workflows/release.yml`, which adds that tag to the images the values file names (`scripts/ci/release-images.sh`) and publishes the `lore-install` chart, with the lore-platform, floor and Utopia charts inside it, to `oci://ghcr.io/re-cinq/charts` (`scripts/ci/package-install-chart.sh`), with the `lore-databases` chart beside it; see `deploy/README.md`. **The install guide** is `docs/install/` (a README that picks the case, then `aks.md`, `gke.md` and `local.md`, one tutorial each, and `flux.md`, which replaces their Helm commands with Flux `HelmRelease` objects); its commands name no version (they install the latest release), and a release needs no commit: `scripts/ci/package-install-chart.sh` stamps the tag into the staged `deploy/install/values.yaml` (`scripts/ci/stamp-image-tags.sh`) and `scripts/ci/check-install-pins.sh <tag> <archive>` checks the packaged archive, in `release.yml` and in the PR-time `install-chart-package` job (which stamps and checks `v0.0.0`). **An upgrade must not change what an install has**: the same job and the release render the three charts from release 2.0.0 (the fixed baseline, pinned by digest in `scripts/ci/chart-compat/baseline.json`) and from the tree with the same values and compare every object whole (`scripts/ci/chart-compat/check.mjs`; what is left out, image tags, chart-version labels and Secret values among it, is named at the top of `contract.mjs`); a difference must be written down with its reason in `scripts/ci/chart-compat/accepted-changes.yaml` or the check fails, and the release publishes nothing before its `compatibility` job passed. **A public mirror** (ADR-055) holds the same workflows and sets the Actions variable `LORE_MIRROR=true`: every job of a workflow that a push, tag, schedule, `workflow_run` or release starts carries `vars.LORE_MIRROR != 'true'` in its `if` (alone or and-ed with its own condition), so nothing there commits to its `main` or releases twice; `scripts/ci/mirror-guards.test.mjs` fails a new such workflow, or job, without it, and exempts a workflow only through its explicit list. Commits flow both ways (ADR-055 amendment): when the public `main` holds commits the private `main` lacks, `syncMirrorMain` (`libs/shared/src/work/release/mirror-sync.ts`, run by the stations sweep `mirror-sync-tick`, by a push to the mirror's default branch, and by the release when it finds the public `main` diverged) copies it to `sync/public-main` on the private repository and keeps ONE pull request open into the default branch, which must be merged with a merge commit; Lore never pushes to the private default branch.
Values files should have sane defaults. No hardcoded secrets — use
K8s Secrets.

**No long-lived credentials anywhere.** Workload Identity on GKE,
gcloud auth for local dev.

**Spec status upkeep.** When a branch implements or completes a feature
described in `specs/<name>/spec.md`, update that spec's `| Status |`
header row in the same branch (Draft → Implemented/Shipped; Rejected for
abandoned designs). The web-ui spec lists render this header as the
status pill — a stale header misreports the org's backlog.

## Key Components

- `apps/mcp-server/` — the MCP server (TypeScript)
- `apps/lore-api/src/transport/route-list.ts` — registry for the HTTP API layer; the native hapi routes are registered by `apps/lore-api/src/app/build-server.ts`, one folder per endpoint under `apps/lore-api/src/transport/routes/` — e.g. `routes/tasks/task-timeline.ts` (`/api/tasks/:uuid/timeline`), `routes/tasks/task-by-pr.ts` (the PR↔task resolver)
- **Outside-service line start** (`specs/machine-callers-own-credentials` FR-634 to FR-663) — a customer's own station service starts one of its lines at lore-api's `POST /api/floor/assembly-lines/{lineId}/start` (`apps/lore-api/src/transport/routes/floor/line-start*.ts`): the floor's start call without `entry`/`lineHash`, in-cluster only (`inClusterOnly`, a proxied request is 404), on its own bearer `LORE_LINE_START_TOKEN` (`current,next` while rotated; no principal, so no other route takes it) for the repositories in `LORE_LINE_START_REPOS`. The starter is the author of the issue its `issue_url` start item names, checked like an event's author (`write`, or read-only under `review_below_write`; Lore's App refused, and a shipped line unless the organisation pack replaces it); an `issue_url` ending `#issuecomment-<id>` makes that comment's author the starter instead, for a pack line only, when the comment is on that issue, unedited (GraphQL `lastEditedAt`) and at most `LORE_LINE_START_COMMENT_DAYS` (14) days old (`line-start-comment.ts`), and Lore comments on the issue who started it, and the start goes through the repository's floor client, which records it in `lore.run_starts` so the git-credential gate passes. Enabled by six chart settings that `lore-install.lineStartChecks` keeps in agreement (`lineStart.*` in `deploy/install`, `lore-platform.lore-api.lineStart`, `lore-platform.platform.lineStart.clientNamespace`). The public guide is `website/src/content/docs/station-services/`
- **Workflow updates after a release** (#4340, `specs/machine-callers-own-credentials` FR-673 to FR-691) — the hourly stations sweep `reconcile-repos` (`apps/stations/src/work/reconcile-repos/`) opens ONE pull request per onboarded repository, on the branch `lore/identity-token-workflow`, for a `lore-ingest.yml` that is missing or stale, with `LORE_REPOSITORY_MOVES` on or off (the switch gates only the credential moves, FR-242): the form of the file comes from the file on the default branch and the recorded CI mode (`workflow-plan.ts`), a pass writes for at most 25 repositories (`pass-order.ts`), the step holds a Postgres advisory lock per repository (`workflow-lock.ts`), gives way to an onboarding in flight and keeps its failure in `lore.repos.last_error` under `workflow: ` (`workflow-step.ts`). A person with `write` on a repository asks for its pull request at once with `POST /api/repos/{owner}/{repo}/workflow-update` (`apps/lore-api/src/transport/routes/repos/workflow-update.ts`: `202`, the event `repo.workflow_update.requested`, an audit row, no GitHub call), which the stations answer in `apps/stations/src/events/workflow-update-handlers.ts`; the web UI offers it as **Update workflows** on the repository's overview, asking `GET /api/auth/access?repo=&level=write`. Update setup is unchanged and stays `admin`
- `libs/shared/src/domain/loops/` — the **loop registry** (2026-10-23): `LOOP_KINDS` names every loop a repository can switch (`implementation`, `review`, `merge`, `triage`, `upkeep`, `digest`, `tickets`) and `loopEnabled(key, settings)` reads each one's switch from its own settings key (`implementation_loop.enabled` off by omission, the top-level `auto_review` off by omission, `auto_merge.enabled` off by omission for `merge`, beside its one setting `auto_merge.min_age_hours`, 24 by default, set on the repo's Settings page (the settings save merges `auto_merge` key by key), `issue_triage.enabled`, `spec_upkeep.enabled` and `spec_tickets.enabled` on by omission, `digest.enabled` off by omission; the spec tickets loop, `specs/spec-tickets` FR14/FR15, is the `spec-tickets` line that files a merged spec's story and task issues, its rows at `GET /api/repos/:o/:r/spec-tickets`, `routes/spec-tickets/`). A loop can also be **paused** without touching its switch (`specs/loop-pause`): `settings.loop_pauses.<key>` = `{reason, run_id, at, until}`, read by `loopPause`/`pauseActive` (`libs/shared/src/domain/loops/loop-pause.ts`); every per-key reader answers false while a pause holds, and one with an `until` lifts by itself. The run-settled station pauses the loop of any line (`loopOfLine`) whose run has a station that ran out of model credit (`creditFailureOf`), with no end, and the interrupted item gets no failed or blocked state; `DELETE /api/repos/:o/:r/loops/:key/pause` (or switching the loop on) resumes it, and for spec tickets and spec upkeep first runs the starved station again (`apps/lore-api/src/work/loops/resume-loop.ts`). The repo page's one **Loops** tab (`apps/web-ui/src/app/repos/[owner]/[repo]/loops/`, `?loop=<key>`; the Backlog and Triage tabs redirect to it) draws a pill per loop with its state dot and one red/green switch button, read from `GET /api/repos/:o/:r/loops` and flipped at `PUT /api/repos/:o/:r/loops/:key` (`apps/lore-api/src/transport/routes/loops/`); under the switches sits ONE board (`loops/board/`): every shown loop's rows joined into the shared sections Current, Backlog, Parked, Awaiting merge, Recently addressed, each loop's route answering those five buckets (`routes/loops/loop-sections.ts`), drawn in the shared `LoopTable`; the code-review loop's page reads `GET /api/repos/:o/:r/code-review` (`routes/code-review/`, the review family's runs through the `line` filter of the floor run pages), and the auto-merge loop's `GET /api/repos/:o/:r/auto-merge` (`routes/auto-merge/`, every PR code review passed, any author, by its newest `auto-merge` run and `pipeline.pr_blocked_reasons`)
- `libs/shared/src/outbound/project/leases/lease-backends.ts` — `DbLeaseBackend` (Postgres CTE-based atomic acquire with takeover detection) + `FileLeaseBackend` (worktree mode under `~/.lore/leases/`) sharing a `LeaseBackend` interface (FR1.6)
- `libs/assembly-lines/` — the floor pipeline files (`src/floor-pipelines/*.yaml`) and the node types; the parsers Lore's floor stations share (`parseReviewVerdict`, `resultTextFromOutput`, `eventLine`, `parsePullRequestUrl`) live in `@re-cinq/lore-sdk/station` (`libs/sdk/src/station/`). The old line files, their loader (`loader.ts`) and the transition replay (`transition.ts`) of the engine Lore ran itself were deleted on 2026-10-02 (`specs/external-floor` FR16.14); a run that engine walked is drawn from the graph stored on its row
- **External floor** (ADR-049, `specs/external-floor/`) — the rewritten Floor ([re-cinq/floor](https://github.com/re-cinq/floor)) runs in the same cluster and is the only engine: `apps/floor`, which it replaced one family of lines at a time, was deleted on 2026-10-02 (`specs/external-floor` FR16); Lore reaches it only through `@re-cinq/floor-client` (`libs/shared/src/outbound/floor/floor-client.ts`, `FLOOR_API_URL` + `FLOOR_SERVICE_TOKEN`). **The code-review family runs there** (the Markdown a pull request changes is reviewed as statements by the `review-docs` agent at `check-docs`, each against the tests it links and a read-only checkout; a pull request of Markdown alone skips the story, and one that only moves coverage links is approved by `finalize` with no agent, `scripts/lore-review-docs.mjs`, `specs/external-floor` FR2.2p to FR2.2s): `libs/assembly-lines/src/floor-pipelines/{code-review,code-review-recheck,code-review-reply,lore-run-settled}.yaml` are floor pipeline files (line + stations, each agent station naming its agent; the agent itself, settings and prompt, is declared once in `libs/shared/src/agent-defaults/<agent definition>.md` and added by `withAgentDefinitions` (`libs/shared/src/outbound/project/agents/pipeline-agents.ts`) when the file is loaded; `pipelineProblems` fails a pipeline file that carries an `agent_definitions` block or names an agent with no md file) that lore-api puts to the floor at every boot — a version is its content, so only a file that changed becomes a new version (`apps/lore-api/src/work/floor/seed-floor-pipelines.ts`). The stations drain turns PR-lifecycle events into `lines.start` / `runs.cancel` (`apps/stations/src/events/floor-review-handlers.ts` → `libs/shared/src/work/review/floor-review-start.ts`: opened→review + started-comment, push→re-check, request-changes review from a trusted reviewer→reply, closed→cancel; gated on `auto_review`, bots skipped; the linked issue's text rides along as the `issue` file). Lore's floor stations live one folder each under `apps/stations/src/code-review/` (`post-review`, `read-review`, `post-reply`, `run-settled`), written with `@re-cinq/floor-station`. lore-api mints the floor's git credentials (`POST /api/floor/git-credential`) and shows floor runs on the existing run page (`apps/lore-api/src/work/floor/`: `floorBackedRuns` answers from Postgres first, the floor otherwise; `FloorRunFeeds` relays the floor's per-run socket onto the `run` channel)
- **The run list is live and the floor's** (`specs/external-floor` FR17, 2026-10-02) — `/assembly-runs` shows the floor's runs only, a page at a time (`GET /api/floor-runs`, `FloorRunReader.page`, the floor's own cursor), each row with its stages (`work/assembly-line-station/mini-pipeline.ts`, drawn by `apps/web-ui/src/components/MiniPipeline.tsx`). It follows them over a `runs` channel of the one live socket (ADR-048): a person's tab opens it with no token, on the session cookie that rides the socket's upgrade (a token minted at `POST /api/floor-runs/stream-token`, kind `runs`, migration 0100, still opens it for a tab loaded before), the browser says which runs are on its page with `watch`; a later page is `liveFetch("/api/floor-runs?…")` over the same socket (`apps/web-ui/src/lib/floor-runs-page.ts`, no server action); and `apps/lore-api/src/work/floor/floor-runs-feed.ts` keeps ONE floor-wide watch (`runs.watchFloor()`, the floor's `GET /assembly-runs/live`) for every viewer, sending `run_started`, a changed run's row, and `resync`. web-ui: `app/assembly-runs/AssemblyRunsLive.tsx` (container) + `run-list-reducer.ts` + `useRunsChannel.ts`. A repository has no runs tab: the list's repository select (every onboarded repo) filters it with `?repo=owner/name` (`GET /api/floor-runs?repo=`, FR17.11, `app/assembly-runs/RepoFilter.tsx`), and the overview's "All runs" links there; the runs Lore's own engine walked are listed nowhere, only reachable by their run page
- **The run graph is floor's** (ADR-049, 2026-11-24) — the run page draws `@re-cinq/floor-graph` (`RunGraphSection`), fed by `floor-graph-line.ts`: the line (`floorLineOf`), every visit plus stations the live stream has running (`liveVisitsOf`), and each human station's badge as its waiting label (`waitingOf`). It opens on the part the run touched; its Whole line toggle shows the rest. `floor-graph` may only be imported by the `app` layer (`layers.yaml`).
- **Spec upkeep on the external floor** (`specs/external-floor` FR14, 2026-10-01) — `libs/assembly-lines/src/floor-pipelines/spec-upkeep.yaml`: `detect-drift → detect-unlinked → update-specs → open-pr → await-ci ⇄ fix-ci → request-review`, one run per onboarded repo started by the stations tick `cron.spec_upkeep.tick` (Mondays 10:00 UTC, `apps/stations/src/work/spec-upkeep-tick/`). The detectors (`libs/shared/src/work/spec-upkeep/findings.ts`) read the traceability graph and call no model; the agent fixes drift and adds test links as two commits. The old `spec_drift` and `spec_coverage_backfill` ticks are gone (2026-10-02, FR16.6), with `gap_detection` and `spec_coverage_validate`: nothing starts a detection line on Lore's own Floor
- **Implementation loop on the external floor** (`specs/external-floor` FR12/FR13, 2026-10-01) — `libs/assembly-lines/src/floor-pipelines/implementation-loop.yaml` (`sync-start → dod → open-pr → tdd-round ⇄ await-ci → test-review → ready-for-review → sync-final → mark-ready → await-pr ⇄ sync-pr → fix-ci`; each `sync-*` is a `loop-sync-check` service station that sends only a branch behind main to a `loop-sync` agent which rebases it and resolves conflicts, `specs/external-floor` FR12.8b; `await-pr` is a router that succeeds only when the pull request MERGES (FR12.26 to FR12.31, 2026-12-01): it reports `conflicting` (→ `sync-pr-rebase`), `ci_red` (→ `rerun-ci`, which re-runs failed GitHub Actions jobs once, then `fix-ci`; red CI on a draft waits), `review` (Lore's findings, or a person's thread after five quiet minutes → the `fix-review` agent → `reply-threads`, which answers each thread), and only once all of that is clear `behind` (→ `sync-pr`, GitHub's own rebase, by the commit count even with no branch rule), otherwise it waits as `ready_awaiting_merge` with the loop's check green "Ready to merge"; a run waiting there holds no `max_parallel` slot, the open ticket pull requests are capped by `implementation_loop.max_open_prs` (20 by default, up to 100), and the `code-review-reply` line leaves loop pull requests alone; `test-review` is an agent that checks the tests the rounds wrote for the refusals the change owes and sends missing ones back to `tdd-round` as the bag file `test-gaps.md`, twice at most, FR12.22). **The loop keeps its pull request mergeable after the run settles** (FR12.19, 2026-10-23): `apps/stations/src/events/loop-upkeep-handlers.ts` answers `github.push` to the default branch and `github.check_suite.completed` for every open loop pull request: an open run's parked wait is judged at once, and a settled pull request that is behind, conflicted or red gets an **upkeep run**, the same line started at `entry: sync-pr` keyed on `backlog: upkeep-<pr>` (`libs/shared/src/work/backlog/loop-pr-upkeep.ts`); the driver is shared code in `libs/shared/src/work/backlog/` (`implementation-loop-tick.ts` picks, `floor-loop.ts` starts, `loop-run-closed.ts` + `loop-infra-deferral.ts` settle and defer). With a floor configured the stations service runs the tick (`apps/stations/src/work/loop-tick/`) and settles tickets in the `run-settled` station (`apps/stations/src/code-review/run-settled/loop-closed.ts`); The old Floor's own wiring of it went with `apps/floor`. A ticket's run is keyed on `backlog:ticket-<n>` (an upkeep run on `backlog:upkeep-<pr>`), not on its task. **A plan's tasks run on the same loop, as tickets** (`specs/external-floor` FR15.0, 2026-10-07): the spec-task executor that dispatched them itself — a second tick with no per-repo opt-in — is deleted, and the `issues` station files each task issue with a priority label instead, so the backlog loop queues it one at a time and only where the loop is switched on (`specs/7-feature-planning` FR-11.13)
- **No node stations and no station pod image** (deleted 2026-10-02): the `lore-station` image, its CLI and the node stations only the old walk dispatched (`detect`, `ingest`, `validate`, `retrospective`, `feature-review`, `pr-review`, `ci-check`) are gone, with the `approval-check` sweep. `apps/stations/src/work/` is one folder per sweep; Lore's floor stations live beside it (`code-review/`, `planning/`, `merge/`, `onboard/`, `implementation-loop/`, `spec-upkeep/`, `digest/`). The issue-filing and merge-step logic sits with the floor stations that use it (`planning/file-issues/`, `merge/merge-step/`)
- **Plans** (ADR-047, `specs/7-feature-planning/`) — a feature is planned as a plan people and the planning agent write together, hosted by lore-api through the [planning-station](https://github.com/re-cinq/planning-station) packages (git deps on its `*-dist-v*` tags; the repo is public). `apps/lore-api/src/app/register-planning.ts` mounts `@re-cinq/planning-sync` (`/api/plans/*` + the `/api/plans/collab` WebSocket) with `pgPlanStore` (`outbound/plans/plan-store-pg.ts`, `lore.plans`/`plan_state`/`plan_versions`) and DB-backed collab tokens (`work/plans/collab-tokens.ts`); its `onApproved` hook starts the `plan-approve` line. Lore's own routes (`transport/routes/plans/plans.ts`): list, collab-token, `drafting`, `refine`, and `refine-all`, which asks one `plan-refine` run for every section holding an answered question or resolved thread no Refine has written in (a Refine ask is a list of sections, `lore.plan_refine_asks.sections`, migration 0165). Each plan button starts a line of its own on the external floor (`specs/7-feature-planning` FR-27): Create and Regenerate `plan-create`, Refine `plan-refine`, Validate `plan-validate`, Generate prototype `plan-prototype`, Approve and Retry spec work `plan-approve` (`libs/assembly-lines/src/floor-pipelines/plan-*.yaml`); every one keys on `args.plan_id` (`planSubject`) and ends when its work is done, so a plan has at most one planning run open and a press while one is open is refused with 409. The agent edits the plan through `lore_plan_edit`. A plan still open on the old `feature-planning` line at the switch finishes there (a run waiting on `merged`) or is moved on its next press (one waiting on `author`). web-ui: `app/repos/[owner]/[repo]/plans/` mounts `@re-cinq/planning-editor` on a `plan` channel of the tab's one live socket (`LORE_WS_URL`, ADR-048), built with `transportFor` + Hocuspocus's `WebSocketPolyfill` seam (`src/lib/live-socket/channel-websocket.ts`). lore-api runs ONE replica while plans are live in it. `lore.features` is gone (migration 0088)
- **No escalation line** (deleted 2026-10-01, #2330): the two-node `file-issue → notify` line, its `escalation-step` station and the `escalation_step` node type are gone, having never run in production. The implementation loop comments on its own tickets (`libs/shared/src/work/backlog/loop-run-closed.ts`)
- `libs/sdk/` — `@re-cinq/lore-sdk` (`specs/lore-sdk`, story #4143; published to npm by `.github/workflows/npm-publish.yml` on `vX.Y.Z` tags, on the public mirror only, with the version stamped from the tag by `scripts/ci/stamp-npm-version.mjs`; on npm since `2.5.1` with `@re-cinq/lore-mcp`; the workflow does a new package's first publish itself with the secret `NPM_TOKEN`, a granular token that bypasses two-factor authentication, which it uses only for a package npm answers 404 for, after which a person registers the trusted publisher and deletes the secret): `LoreClient({ url, token, timeoutMs?, fetch? })` (an empty token sends no `Authorization`) / `LoreClient.fromEnv()` (`LORE_API_URL`, `LORE_TOKEN`), the org views (`runs`, which also reads a run's bag and visits and answers a waiting visit, and `blobs`, so an outside station service reads the floor with a `read` token that reaches onboarded repositories only and holds no `FLOOR_SERVICE_TOKEN`, `website/src/content/docs/station-services/migrate-to-the-sdk.md`; `projects`, whose `list` reads `GET /api/repos/onboarded`, the onboarded repositories by name with no settings, `apps/lore-api/src/transport/routes/repos/onboarded.ts`; `memory`, `episodes`, `runs`, `lines`) and `project("owner/name")` (context through the context builder only, tasks, loops, plans, issues with their labels, comments and `canWrite`, the `git` view (the reads of a repository on its git host and, with `write`, `createBranch`, `resetBranch`, `commit`, `pulls.create` and `pulls.update`, each made by Lore's App, audited as `github_write`, and reset and commit refused on the default branch, ADR-056), tickets, trace, and `knowledge.search` / `knowledge.fetch`, which read the knowledge port's read side through lore-api's `GET /api/repos/:o/:r/knowledge/search` and `/knowledge/items`, `apps/lore-api/src/transport/routes/knowledge/knowledge-read.ts`: Lore's own kinds and keys, `not_set_up` told from empty, a layer that could not be read a 502), one lore-api route per method, every answer checked against its schema and every refusal one `LoreError` with a `code`; `@re-cinq/lore-sdk/station` holds the station helpers (`resultTextFromOutput`, `eventLine`, `parseReviewVerdict`, `parsePullRequestUrl`, `isAttributedLine`), which lore-shared and the stations import from it, so lore-shared depends on the SDK and never the reverse; lore-shared's station adapters (`libs/shared/src/outbound/project/lib/station-http.ts`) call the issue list, create and update, the trace document and the ticket search through `LoreClient` and keep their own wait on a 429 around them (`specs/lore-sdk` FR-021), while the routes the SDK has no view of keep their own HTTP code there; no retry, no Dgraph, runtime dependency zod only (`package-boundary.test.ts`). **The fake Lore** (`specs/lore-sdk` FR-022 to FR-026): `npx @re-cinq/lore-sdk fake [--seed <file>] [--port <n>] [--scope <scope>]...` (`libs/sdk/src/cli.ts`, `fake/fake-server.ts`, the only files that import a Node built-in) serves every SDK route on `127.0.0.1` from a JSON seed held in memory (`fake/seed.ts`, `SeedSchema`) and prints `export LORE_API_URL=…` / `export LORE_TOKEN=…`; `createTestLore(seed)` from `@re-cinq/lore-sdk/testing` is the same fake in-process through the client's `fetch`. It is written against the wire contract, not on lore-shared's port doubles: each handler (`fake/*-routes.ts`) is typed by its route's generated request and answer, every answer is checked against the contract before it leaves, and the token check reads each route's `x-required-scope`, which `gen-contract.ts` writes into the runtime contract with the request body schemas (401 `unauthorized` / `invalid token`, 403 `insufficient scope`, lore-api's own words; the SDK maps that 403 to `insufficient_scope`). Its types and runtime contract are cut from `apps/lore-api/openapi.json` by `libs/sdk/scripts/gen-contract.ts` for the routes in `libs/sdk/src/routes.ts` (`SDK_ROUTES`, which lore-api's `untyped-nodes.test.ts` also reads); `npm run gen:api-types -w @re-cinq/lore-api` regenerates it and `scripts/check-openapi-drift.sh` fails a stale copy Its example station (`libs/sdk/examples/station/`: `my-station.ts`, `seed.json`, the pack with the line `issue-summary`) is run end to end by the `sdk-studio` check (`npm run test:studio -w @re-cinq/lore-sdk`): the `floor-studio <pack> --no-open` command and its test floor, the fake Lore, the station as its own process, and a `test.start` on the studio's socket (`examples/station/studio.ts`); the package names `^0.15.0` of `@re-cinq/floor-station` and `@re-cinq/floor-studio` as optional peers.
- `libs/shared/src/domain/models/` — **the single source of truth for every persisted shape**. One file per entity: a Zod schema, the type inferred from it, and a `ColumnMap` binding each camelCase field to the snake_case column that stores it. Adapters build their SELECT lists with `selectList()` and map rows with `fromRow()`; API contracts derive their stored fields with `wireSchema()`, so one declaration reaches from the column to the generated web-ui type. `models.test.ts` discovers the folder rather than taking a registry, and FAILS on a table model whose schema will not resolve
- **Utopia mirror** (ADR-052, `specs/utopia-graph-mirror/`) — what lore-api ingests is pushed into the repo's Utopia knowledge base, one **source per kind** (`lore.utopia_kind_sources`, migration 0114, `apps/lore-api/src/work/utopia/kind-source.ts`, made on the first push to it): `docs` (an `api` source) takes every spec, ADR and other markdown document **whole** as text led by its path (`libs/shared/src/domain/utopia/docs/doc-text.ts`); `git-history` takes each default-branch commit as the standard text of the commit (`git-history/commit-text.ts`, `utopia-commits.ts`, cursor `commits_head`, posted on `github.push`); `github` takes every issue and pull request, tag and published release as text (`github/tracker-text.ts`, `release-text.ts`, cursor `tracker_since`, posted on `github.tracker.changed` and `github.release.changed`); `test-coverage` (a `statements` source) keeps the structured links: each spec statement with its `validated_by` tests and `implemented_by` files (`docs/doc-statements.ts`), the tests with their outcomes and `covers` line ranges, and the code definitions, so the chain from a statement to its code is one source. Code is linked, never copied. The `stmt:` ids last pushed per document are kept in `lore.utopia_pushed_items` (migration 0123); a statement gone from a document, or every statement of a deleted one, is tombstoned and then swept with `POST /kbs/{kb}/sources/{source}/missing/cleanup` under `UTOPIA_TOKEN`, because a tombstone alone only marks the item missing and leaves its facts standing (`libs/shared/src/work/utopia/docs/mirror-document.ts`). `libs/shared/src/outbound/utopia/utopia-client.ts` pushes (`UTOPIA_API_URL`, chart `utopia.enabled`); a source's push key lives in `lore.utopia_kind_sources`, never in settings, which read routes serve, and only the `lore` role reads it; the id of the `docs` source is in `settings.utopia.docs_source_id`, which context assembly's Utopia arm searches. A failed mirror is logged and counted (`lore_utopia_mirror_failures_total`), never an ingest failure; a repo's old `lore` source is its `test-coverage` source (migration 0116), because Utopia holds one document with a given content per base and purging a source costs seconds a document; every base was moved so on 2026-10-23 (FR19). `POST /api/repos/:o/:r/utopia/setup` (admin, a person's Utopia session token + workspace id) creates the KB, imports `libs/shared/src/domain/lore-ontology.ttl`, binds the kind words and saves the KB id to settings (`settings.utopia.kb_id`, which switches the repo's mirror on) and to `lore.utopia_bases` (migration 0119, by base name, so the org `<org>/memory` base, which has no settings, is found too); it creates no source; with `UTOPIA_TOKEN` (a Utopia write PAT, `utp_pat_…`, of the Lore person, GSM `lore-utopia-lore-api-token`) and `UTOPIA_WORKSPACE_ID` set, a repo's first mirrored push runs the same setup itself (`work/utopia/setup/auto-setup.ts`, one setup per repo per process; a failed setup is a failed mirror), creates the kind sources, and re-imports the ontology into a base whose `settings.utopia.ontology_version` is below `LORE_ONTOLOGY_VERSION` before pushing. `POST /api/repos/:o/:r/utopia/backfill` (admin) mirrors every document at the default branch's head, then walks commits, issues and pull requests, releases, memories and episodes; the stations sweep `utopia-backfill-tick` (`cron.utopia_backfill.tick`, Sundays 02:30 UTC, delivery held 12 h) posts it for every onboarded repo one at a time over `node:http` with a 30-minute wait (fetch gives up after 5 minutes without headers), skips a 409 repo and stops on a 503. Tests and code have no backfill route: they reach `test-coverage` on the next CI delta. Commits, issues, pull requests and releases are sources of their own (`commits`, `issues`, `pull-requests`, `releases`), each record a `.md` file, and each is also pushed to `test-coverage` as an exact-name statements skeleton (commit, pull request, issue, tag and release names, authors and relations); their extraction is off unless a repo sets `settings.utopia.history_extract`, which turns it on once and re-extracts them.
- `libs/shared/src/lib/path-match.ts` — `allPathsMatch()` minimatch wrapper; returns true only when **every** changed path matches at least one allowlist glob
- `libs/shared/src/domain/github-host.ts` — `githubHost()` reads `GITHUB_HOST` (default `github.com`, a bare host name), `githubUrls(host)` gives the web, API (`https://<host>/api/v3` off github.com), and OAuth URLs, and `githubHostPattern(host)` the host for a `RegExp`; one install talks to one GitHub host, so every link, API client, floor repository name and git remote derives from it (web-ui keeps its own copy, `apps/web-ui/src/lib/github-host.ts`, with the host handed to client components by `GithubHostProvider`)
- `libs/shared/src/domain/pr-body.ts` — `prFooter()` composes the standard `Lore-Task: <uuid>` (+ optional `Refs #N`) PR-body footer used by every Lore-authored PR
- `libs/shared/src/domain/commit-trailers.ts` — `formatTrailers()` / `parseTrailers()` / `formatValidatesTrailer()` / `parseValidatesTrailers()` exported via `@re-cinq/lore-shared`. (There is no `lastStageOnBranch()`: the branch-trailer resume it belonged to was retired with the in-process walk, and nothing replays `pipeline.station_runs` any more: a run's position is the floor's to answer.) Trailers are emitted unconditionally on every Lore-authored commit regardless of dark-mode setting (audit substrate for both modes)
- `libs/shared/src/outbound/project/tasks/task-queue-{port,pg,memory}.ts` — `TaskQueueRepository`: the org-wide (repo-agnostic) `pipeline.tasks` claim/sweep mechanics single-sourced out of Floor — `claimNextPending` (worker poll, immediate-first + 30s grace), `findRecoverable`/`findStaleRunning` (crash-recovery + safety-net sweeps), and `countUnmergedInGroup`, the group count the dormant spec-status flip still reads. The spec-task DAG dispatch it also held (`findReadySpecTasks`, `runningSpecTasks`, `claimSpecTask`, `completeSpecTask`, `hasSpecTasksForSlug`) went with the type (2026-10-07). Pg adapter + InMemory double (the behavioral spec) + colocated tests. Repo-scoped task *record* ops stay on `project.tasks`
- `libs/shared/src/outbound/project/events/event-reporter-{port,pg,memory}.ts` — `EventReporter`: the `pipeline.events` PRODUCE side, `insert` only, delegating to the shared `events.ts insertEvent` (idempotent on `dedupe_key`, fans out one `pipeline.event_deliveries` row per subscriber in the same statement). The CONSUME side is `event-deliveries-{port,pg,memory}.ts` (`claim` with `FOR UPDATE SKIP LOCKED`, `markDone`/`markFailed`/`markDead`, `reapStuck`, `pruneHandled`), always on the subscriber's own delivery row. `pipeline.events` carries NO status: the legacy `status`/`attempts`/`claimed_at`/`next_attempt_at`/`handled_at`/`error` columns were dropped by migration 0072 after every event ever captured sat at `pending` forever and read as a 104,000-row backlog on 2026-09-09. The consumer is the stations drain (`apps/stations/src/events/`); the Floor's own loop and registry went with `apps/floor`
- `libs/shared/src/outbound/project/agent-run-events/agent-run-events-{port,pg,memory}.ts` — `AgentRunEventsRepository`: the `pipeline.agent_run_events` per-tool-call agent telemetry behind the live run visualization (`specs/assembly-line-run-viz`, ADR-037). Three methods — `insertBatch` (the ingest write, which resolves `agent_cr_name` → `assembly_line_id`/`node_id`/`iteration` against `pipeline.station_runs` at write time via a `LEFT JOIN LATERAL`, newest node wins, and keeps an uncorrelated row rather than dropping it), `listSince` (the SSE catch-up read, scoped to one run and a cursor) and `pruneOld` (the retention reap). `AgentRunEventRow.id` is a string-encoded bigint — it outgrows `Number.MAX_SAFE_INTEGER` and doubles as the SSE `Last-Event-ID` cursor, so it is never narrowed to a JS number. Table + the correlation index come from migration `0031_agent_run_events.sql` (no FKs, deliberately: skip-not-fail ingest must never drop a batch).
- `libs/shared/src/outbound/project/leases/lease-backends.ts` — `LeaseBackend` gained `reapExpired(cutoff)` (Db DELETE…RETURNING with OTEL span, File scan, `InMemoryLeaseReaper` double) so the lease-reaper goes through `project.leases` instead of a Floor-local repo
- `apps/lore-api/src/outbound/github-client.ts` — consolidated GitHub auth (App + token fallback)
- **The local task runner was removed on 2026-11-13** (`specs/local-task-runner`, Retired): nobody used it, and tasks run in a local minikube. The MCP adapter registers no tool that claims or runs a task on the laptop (`lore_run_task_locally`, `lore_claim_and_run_locally`, `lore_list_local_tasks`, `lore_cancel_local_task`, `lore_configure_local_runner`), and it no longer polls for pending tasks (`lore_enable_task_notifications`, `lore_disable_task_notifications`, `lore_list_pending_tasks`, `lore_skip_task`); the statusline shows no pending or local count.
- `apps/lore-api/src/work/pack/` — client packs (`specs/client-packs`, `website/src/content/docs/packs/layout.md`): a client's git repo (`LORE_PACK_REPO`) supplies assembly lines (`<line>/assembly-line.yaml`, `pipeline.yaml` still read), agents (`<line>/agents/`) and catalogue skills (`skills/<name>.md`, in the format of `libs/shared/src/agent-defaults/skills/`); `skills` and `agent-skills` are reserved folder names, and a pack-managed skill is locked (`409 pack_managed`) while `LORE_PACK_REPO` is set. **A repository's own `.lore/` folder** (`specs/repo-packs`; documented for users in `website/src/content/docs/repository-packs/`): `syncRepoPack` (`sync-repo-pack.ts`) reads `.lore/agents/` at the default branch's head and writes each agent file as that repository's variant on the floor, so only that repository's runs use it; it removes only variants it applied, keeps one row per repository in `lore.repo_pack_syncs` (migration 0160: commit, what the folder supplies, refused files, last error) and answers `unchanged` at the same head and layers below. The stations ask for it at `POST /api/repos/{owner}/{repo}/pack/sync` on every push to an onboarded repository's default branch (`apps/stations/src/events/repo-pack-sync-handlers.ts`) and for every onboarded repository in the `pack-sync-tick` sweep. The skills of the folder are applied too: each `.lore/skills/<name>.md` is the repository's own row of `lore.skill_definitions` (`project_id` = the repository, `PgSkillDefs.putRepoSkill`, written only when it differs, removed only when the last sync listed it, kept while its file is refused), served by `GET /api/skill-definitions/{name}` to a run's pod of that repository only, by the repository its gateway token names, and a name of a skill baked into the gateway image (`BAKED_SKILL_NAMES`) is refused. A line folder whose name no shipped or organisation pack line has is a new line of the repository, put on the floor by `sync-repo-lines.ts` under an id that names the repository (`<owner>-<repo>-<line>`; its inline stations `<line id>-<station>`, the agents new to the repository `<owner>-<repo>-<name>`, `scoped-pipeline.ts`, `repo-line-ids.ts`) only when it differs, and archived with its stations and its no longer used agents when the folder goes (a floor 409 for open runs keeps it listed for the next sync). A line folder named like a line below is the repository's own version of that line: its stations and new agents go to the floor scoped as a new line's do, its files as blobs named by hash in its body, and the line itself under its unchanged id through `floor.lines.forRepo(<github host>/<owner>/<repo>).put` (never `importPipeline`, which would replace it floor-wide; `own-line-versions.ts`), and a version of a line with no floor-wide version is refused like a file, so the floor runs it for that repository's starts only (every start goes through `FloorRuns.start`, which names the repository; `upgrade-run.ts` offers that version too); removing the folder archives only that version. The loader refuses any line carrying `schedules:`, `archive:` or `start.on:`, one naming a station neither its file nor the floor holds, and a version of a shipped line that leaves out a station Lore answers or starts a run at by name (`ANSWERED_STATIONS`, `libs/shared/src/domain/loops/answered-stations.ts`, which the pr-ready-check sweep, the loop upkeep entry, issue triage and planning read their names from) (`repo-line-refusals.ts`). A person starts it from the repository's **Lines** tab (`apps/web-ui/src/app/repos/[owner]/[repo]/lines/`): `GET /api/repos/{owner}/{repo}/lines` lists what the last sync row lists (short name and floor id, the line's own id for a repository's version of a line below, empty before a first sync) and `POST /api/repos/{owner}/{repo}/lines/{line}/start` (repository `write`, `routes/repo-lines/repo-lines.ts`, `repo-lines.ts`) starts it through the repository's `FloorRuns.start` with the person as `started_by`, 404 for a line the row does not list; an outside service starts it at the line-start route by its short name or floor id (a repository's version of an organisation-pack line under that line's own id, `LineOwners.ownVersions`), and that route refuses another repository's line (`LineOwners`). No loop, tick or event starts one: `floor-client-boundary.test.ts` fails a start in `apps/stations/src` or `libs/shared/src/work` that names a line other than a shipped line id. The repository's Agents tab reads `GET /api/repos/{owner}/{repo}/pack` (`read-repo-pack.ts`): the last sync, and for every value of each agent the layer that set it (`agentValueSources`: repository, organisation pack, organisation or Lore) with a link to the file at its commit; lore-api decides the layer and the page only draws it (`SourceMark`, `LastSyncCard`). `POST /api/pack/export-variants` (admin; `work/pack/export-agent-overrides.ts`, `specs/repo-packs` FR-RP-32) is the one-time export of every repository variant the floor holds: it opens one pull request per onboarded repository, on the branch `lore/export-agent-overrides`, adding the variant's `.lore/agents/<name>.md` files (a dry run lists the files and opens nothing, and is the default; a repository with such a pull request in any state, or the same files on its default branch, gets no second one).
- `scripts/` — install.sh, lore-doctor, lore-init, glue scripts
- `website/` — the public documentation site (Astro Starlight, the floor site's layout and look), published to the PUBLIC repository's GitHub Pages by `.github/workflows/docs.yml`, whose jobs carry `vars.LORE_MIRROR == 'true'` and so run on the mirror only (ADR-055 amendment 2026-12-01). Its SDK section, `website/src/content/docs/sdk/`, documents `@re-cinq/lore-sdk`: pages written by hand (install and scopes, one per view group, errors, versions, testing), whose TypeScript examples, with those of `station-services/`, the `docs-site` quick check type-checks against the built package (`website/scripts/check-examples.mjs`; a fence's `title="src/x.ts"` names the file, so one page's files import each other). The quick guide `station-services/local-setup.md` shows the files of `libs/sdk/examples/station/` verbatim, held equal by `scripts/ci/sdk-docs.test.mjs`, and a reference under `sdk/reference/` that `starlight-typedoc` writes from `libs/sdk/src` on every build, one module per entry the package's manifest exports (`website/scripts/sdk-reference.mjs`); the `website-build` PR check builds the whole site with the website's own packages, as the mirror does. The install and upgrade pages are not written there: `website/scripts/generate-pages.mjs` makes them at build from `docs/install/`, `docs/github-setup.md` and `deploy/install/README.md` (`website/scripts/pages.mjs` lists which guide becomes which page), so a guide is edited in place; the `docs-site` quick check fails a pull request that renames a heading the site splits a guide at, or puts a private host name on a page
- **The client pack template is generated** — `re-cinq/lore-assembly-lines` is built from Lore and never edited by hand: `apps/lore-api/src/work/pack/pack-export.ts` (`npm run pack:export -w apps/lore-api -- <dir>`) exports every line, the agents lines name, the catalogue skills and `apps/mcp-server/agent-skills/`, and `scripts/ci/publish-pack.sh` pushes it straight to the repository's main. `.github/workflows/pack-publish.yml` runs both on every merge to main, held while the repository variable `LORE_PACK_PUBLISH_HOLD` is `true` (an embargoed prompt or hook fix), with a GitHub App token from the secrets `LORE_PACK_PUBLISH_APP_ID` / `LORE_PACK_PUBLISH_APP_PRIVATE_KEY`; `release.yml`'s `pack-tag` job puts the release tag on it (`specs/client-packs`, Published Template)
- `scripts/infra/` — setup-db.sh, reembed.sh, seed-secrets.sh
- `deploy/chart/charts/ui-helm/migrations/` — ordered, idempotent `NNNN_*.sql` applied to `lore-db` on every deploy by a `pre-install,pre-upgrade` Helm hook Job (`lore-platform/charts/ui-helm/templates/migrate-{job,configmap}.yaml`), tracked in `lore.schema_migrations`, connecting as `lore` (the DB owner — no superuser needed) via the chart's `dbPasswordSecret`. Runs on every Argo CD sync of the umbrella. The hook now fires on every umbrella upgrade regardless of which service changed; it is idempotent (skip-if-applied) so re-running on a floor/mcp deploy is a no-op. Baseline schema still comes from `setup-*-schema.sh`; incremental changes go here.
- `.claude/skills/` — platform skills (lore-help, lore-feature, lore-pr, lore-init, lore-agents, lore-suggest-links, lore-test-commands), installed to `~/.claude/skills` by `npx -y @re-cinq/lore-mcp@latest setup`. **Every skill documents itself**: each `SKILL.md` ends with a `## Help` block fenced by `<!-- lore-help:begin -->` / `<!-- lore-help:end -->` (required `**Summary.**` + `**Usage:**`), which `/lore-help` extracts verbatim to build its index, per-skill detail, and task router — there is no second copy to keep in sync. `scripts/check-skill-help.sh` (the `skill-help` PR check) fails a skill that ships without one. the adapter refreshes a changed skill at start rather than skipping it, and `lore-doctor` fails when an installed skill differs from the checkout — a stale copy would make `/lore-help` describe behaviour that is not installed. See `specs/lore-help/spec.md`
- `deploy/chart/` — the single umbrella Helm chart for the service workloads (lore-api/ui/lore-db and the other subcharts under `charts/`); each subchart stamps its own namespace so one release spans them.
- `specs/` — speckit artifacts (spec, plan, tasks, research, contracts)
- `specs/assembly-line-run-viz/spec.md` — live assembly-line run observability (Shipped): projects every claude stream-json line POSTed to `POST /api/agent-events` into `pipeline.agent_run_events` (write-time truncation + `file_paths` extraction, correlated to `station_runs` via `source.agent` == `agent_cr_name`, 14-day prune), and since 2026-09-23 (FR7, ADR-048) streams it as the `run` channel of the browser's ONE live WebSocket at `/api/ws` on lore-api (was one SSE connection per run at `GET /api/assembly-runs/{id}/stream`, 2026-09-09) — `agent_event` (cursored by row id, resumed via the open's `after`), `node_status`, `run_status`, `task_event`, `ci_check` (snapshots, re-sent on every open) — fanned out by Postgres `NOTIFY` triggers (migration 0070) into ONE feed per run (`apps/lore-api/src/work/assembly-line-station/run-feed.ts`) that re-reads once and forwards to every registered viewer; a person's tab opens the channel with no token, on the session cookie that rides the socket's upgrade, and every browser read and write of the page (events, turns, bag, dod, blob previews, node logs, pull files, visit reads, cancel, run a node, upgrade) is a `request` on the same socket, `liveFetch` (`apps/web-ui/src/lib/live-fetch.ts`), answered by lore-api's own run routes as the person, so the web-ui's `app/api/assembly-runs/[id]/*` proxy routes and the run's token server action are gone (ADR-053); a run-bound token minted by `POST /api/assembly-runs/{id}/stream-token` (`lore.live_tokens`, migration 0091) still opens it for a tab loaded before. The page (`RunLiveShell` → `RunVisualizationPanel`) renders the DAG with a persistent inspector beside it (auto-selects running → failed → last finished; model badge per agent node from the resolved catalog) — the run views draw THAT graph too: the API serves it and web-ui stopped keeping a hand-transcribed copy of the builtin YAMLs, which could only ever describe the CURRENT blueprint and went stale the moment one changed — the transcript as a terminal session with the task's transitions folded in, a Definition of Done card (implementation-loop FR16) and per-file PR diffs (FR8); the 10 s `router.refresh()`, the Timeline card, the replay scrubber and the Event Timeline card are retired. Adding an unlinked statement REQUIRES flipping its `| Status |` row to `In Progress`, or `eslint .` goes red repo-wide
- `adrs/` — architecture decision records (MADR format)
- `adrs/ADR-048-one-websocket-for-live-channels.md` — ONE WebSocket per browser tab at lore-api's `/api/ws` (`apps/lore-api/src/work/assembly-line-station/`: `live-socket.ts` mounts the upgrade beside the plans library's, `protocol.ts` is the JSON channel envelope published in OpenAPI as `LiveClientMessage`/`LiveServerMessage` + root `x-websocket`, `run-channel.ts` + `run-feed.ts` serve a run's viewers from one feed per run, `plan-run-channel.ts` + `plan-run-watch.ts` serve a `plan-run` channel (a plan's current planning run and its facts, followed across runs through one shared viewer of the floor-wide feed, with no agent events and no `ci_check`; token kind `plan-run`, migration 0128, minted at `POST /api/repos/:o/:r/plans/:id/run-stream-token`), `plan-channel.ts` tunnels Hocuspocus bytes to the collab server `registerPlanning` returns, `live-tokens.ts` mints/verifies the run-bound tokens). web-ui side: `apps/web-ui/src/lib/live-socket/` (`connection-machine.ts` pure reconnect/resubscribe reducer, `client.ts` IO shell, `pending-requests.ts` the `request`/`response` pairs the client owns — a GET is sent again after a reconnect, any other method is rejected on a drop, 30 s timeout —, `LiveSocketProvider.tsx` mounted in the root layout so navigation keeps the socket and hands it to `lib/live-fetch.ts`, `channel-websocket.ts` the Hocuspocus polyfill) + `useRunChannel` on the run and task pages. The socket is opened on the UI's own host (`LORE_WS_URL: wss://lore.gcp.re-cinq.com/api/ws`, the `lore-ui-live` ingress sends that path to lore-api) so the httpOnly session cookie rides the upgrade. Supersedes ADR-037's transport choice; ADR-037's amendments on the contract and the fan-out still hold (`run-notify-hub.ts` holds one `LISTEN lore_run_stream` client outside the pool, `run-stream-session.ts` is the snapshot/replay/re-read reads). Durability lives in the table, not the bus. The raw stream is NOT discarded — since #1148 it lives in `pipeline.agent_run_turns` (`specs/turn-level-transcript-store`, readable at `GET /api/agent-turns/{assemblyRunId}`); the earlier fire-and-forget GCS archive is retired
- `adrs/ADR-053-lore-api-is-the-identity-provider.md` — the web UI's sign-in is lore-api's: it holds the GitHub OAuth app (`apps/lore-api/src/transport/routes/auth/`, `GET /api/auth/login|callback`, `POST /api/auth/redeem|logout`, `GET /api/auth/me|access`), checks the org, and mints a `user` token row lasting the org setting `session_length_hours` (8 hours by default; 24, 168 or 720 from the Settings page's "Sign-in session" card, `libs/shared/src/domain/session-length.ts`) in `pipeline.api_tokens` carrying the person and their readable repos; the UI keeps it in an httpOnly `lore_session` cookie and holds no service token, OAuth secret or NextAuth secret. Every page watches its session from the tab (`apps/web-ui/src/app/SessionWatch.tsx`, asking the UI's own `GET /api/auth/session`) and shows a "Your session has ended" dialog with the way back to sign in. Every org member gets the `admin` scope for now (`SESSION_SCOPES`), until Lore has roles of its own. Local UI against production needs only `LORE_API_URL`
- `adrs/ADR-045-npm-package-publishing.md` — the npm publishing convention for `@re-cinq` product packages (manifest shape, `v*` tag releases, tokenless trusted publishing over OIDC, the tag-matches-version guard, the first-publish token caveat, PA-17 hardening); reference implementation is `ai-agent-subsystem/packages/agent-contracts`
- `teams/` — per-team CLAUDE.md files
- `libs/shared/src/outbound/project/lib/github-port.ts` — the `GitHubPort` / `PullRequestsPort` the Project facade reads through (branch, commit, PR, issue, repo content). The old floor `CodePlatform`/`GitHubPlatform` were removed once floor consolidated onto this shared surface.
- `libs/shared/src/outbound/project/lib/platform-github.ts` — the single octokit adapter implementing both ports (App-or-token auth, paginated reads, `getInstallationToken`); the only production octokit importer. Floor's duplicate adapter was deleted.
- `apps/web-ui/src/lib/github.ts` — GitHub App client for web-ui (PR status fetching)
- `apps/web-ui/src/lib/api/` — the typed clients web-ui reads through. It holds **no database pool**: all 143 queries moved behind lore-api routes (#1226), `pg` is no longer a web-ui dependency, and `lore/no-sql-in-web-ui` runs at `error`. Response types are aliases over `src/lib/api/schema.d.ts`, generated from `apps/lore-api/openapi.json`
- `apps/web-ui/src/app/specs/page.tsx` — global cross-repo spec browser; reads the spec-traceability graph via `src/lib/trace-api` (`fetchAllSpecs`), renders `GlobalDocsView` linking each entry to the per-repo detail page; not the `chunks` table. Not in the sidebar nav (reachable via repo pages or direct URL)
- `apps/web-ui/src/app/specs/[...path]/page.tsx` — global spec detail view; `[...path]` catch-all reconstructs the `encodeURIComponent`-encoded file path (single segment); renders one `SpecDocument` per repo holding that path (markdown from `fetchTraceSource`, statement overlay from `fetchTraceDocument`); breadcrumb reads "Specs"; empty state instead of a 404 when the path has no graph data
- `apps/web-ui/src/app/repos/[owner]/[repo]/specs/page.tsx` — per-repo spec list via `SpecListView`, sourced from `fetchSpecSummaries`; each entry links to the per-repo detail page. Specs are projected into the graph by CI on push to `main` — no manual "add spec" write path, no `{schema}.chunks` writes
- **A task has no page of its own** (deleted 2026-10-05): `/assembly-runs/<task id>` redirects to the task's newest run (`apps/web-ui/src/app/assembly-runs/[id]/page.tsx`; `GET /api/assembly-runs?task_id=` reads Postgres, then the floor), and a task nothing ran for renders `TaskWithoutRun`. The run header carries the task's Cancel button
- `libs/shared/src/lib/business-hours.ts` — IANA-TZ-aware gate used by safety crons
- **`spec-test-coverage` v3 (2026-06-02):** source of truth for spec→test links is markdown inside `spec.md` — `Statement. ([validated by name](path/to/test.ts#L42))` at end of each statement. The web UI renders them from the traceability graph: `lib/trace-api.ts` fetches the `/trace` document, `lib/trace-statement-info.ts` adapts its statements, and `SpecDetails.tsx` colors them (the parsing itself lives in `libs/shared/src/spec-{segment,link-parser}.ts`); no DB linker tables (`spec_statements` / `spec_test_links` / `spec_coverage_runs` dropped in migration 0008). Three write-paths:
  - **Authors hand-write the links** (free; just edit `spec.md`). A link's label ends in the **content hash** of its cited line (`[validated by adds numbers @1e7912b3](t.test.ts#L42)`, `` [`t.test.ts@1e7912b3`](…) ``: sha256 of the line lowercased with all but `a-z0-9` removed, first 8 hex; `libs/shared/src/domain/anchor-hash.ts`, ported to re-lint and `apps/lore-code-trace`, all three pinned by `anchor-hash.fixtures.json`). The hash follows the line when code moves; the `#Lnn` is only where GitHub opens. `re-lint/no-stale-spec-links` (a **warning**, `scope: "authored"`) adds the hash and repoints only the links on spec lines the branch wrote, under `eslint --fix`; the `spec-link-upkeep` workflow repoints every other link after each merge to main in a pull request of its own (merged by the job; base kept in `refs/spec-link-upkeep/base`, the commit it last processed). Only `re-lint/no-rotten-spec-links` is an **error**: a link nothing can repoint (no line carries its hash, its test was rewritten beyond recognition, a title no test carries, an anchor on a blank or closing line). The graph stores a hashed link at the line its hash sits on at the ingested commit (`TestChunk`/`CodeChunk.anchor_hash`; `CodeChunk` xid is `repo|path|hash`), the binder matches a test descriptor's `anchorHash` (its declaration line, stamped by lore-code-trace) before any line range, and the Utopia mirror finds the test at the hash's line, keeping its title-based name and storing `anchor_hash`. The spec pass runs AFTER eslint and prettier have reflowed the test files (`npm run format` and `scripts/ci/format-changed.sh` both end with it): run before the reflow it computes anchors the reflow then moves, and the next run keeps them as hand-written. `scripts/spec-links/reanchor.mjs` stays as a no-op that exits 0, for the recipes that still run it.
  - **`/lore-suggest-links`** (subscription-billed, on-demand, single-spec) — Claude Code skill that walks through the same judge pipeline locally and opens a PR against the spec's repo. See `specs/local-link-suggester/`. Subscription tokens, no API spend.
  - **`spec-upkeep`** (weekly, on the external floor, `specs/external-floor` FR14) — finds testable un-linked statements from the traceability graph and adds the links in the pull request it opens. It replaced the `spec-coverage-backfill` line, whose tick was removed on 2026-10-02.

  A broken link is caught by the `spec-links` check on the pull request that breaks it; the daily and post-ingest validate pass on Lore's own Floor was removed on 2026-10-02 (FR16.6). See `specs/spec-test-coverage/`. Two of its findings are also an **error** in a local `eslint` run on specs and ADRs, through the same parser: `lore/no-misplaced-spec-links` (`scripts/eslint-rules/no-misplaced-spec-links.mjs`) reports a test link with text after it in its statement (it validates nothing; the link group always ends the statement) and a `#Lnn` past the end of the cited file.
- `libs/server-core/src/work/context/context-assembly.ts` — context assembly with YAML templates
- `libs/server-core/templates/` — YAML context assembly templates (default, review, implementation, research)
- `libs/shared/src/work/repo-validation/repo-validation.ts` — deterministic validation (lint/typecheck detection for Node/Go/Python/Rust)
- `apps/lore-api/src/work/repo/repo-validation-cli.ts` — CLI wrapper for validation in K8s Job pods
- `scripts/slack-app-manifest.yaml` — Slack app manifest for /lore slash command
- `libs/shared/src/work/episode-writer.ts` — shared episode writer with Haiku-driven auto-curation
- `libs/shared/src/outbound/llm/prompt-cache.ts` — `getCacheControl(jobName)` (ephemeral + optional `ttl: "1h"`), `computeCachePrefixHash` (djb2 over system + tool schemas), `analyzeCacheBreak` (in-memory per-job tracker classifying hit / first-call / prompt-changed / ttl-expired)
- `apps/stations/src/work/consolidation/consolidation.ts` — the nightly fact consolidation (pattern extraction), a stations sweep posted to by a courier; importance decay is its sibling sweep `importance-decay`
- `libs/server-core/src/outbound/session-tracker.ts` — passive session tracking (tool calls, ring buffer, exit dump)
- `scripts/context-evals/` — the context evals (`specs/context-evals`), run from a developer machine, never on a schedule: for every onboarded repository the runner samples 20 ingested ADRs and specs and posts each to lore-api's `POST /api/context-evals`, which writes a question from the document, assembles the context an agent would get, and reports found, answered and useful share. A run fails a repository under 85% found-and-answered. No question file, no stored baseline, no model key on the machine: the model is `Llm.for("eval")` in lore-api (Vertex by chart value)

## Test Interface (project-test-interface)

An optional, per-repo, language-neutral interface that lets a project's own
test runner be the authoritative source of test discovery + per-test
coverage, feeding the spec-traceability graph. **Zero-LLM, deterministic.**
See `specs/project-test-interface/` (+ `contracts/test-commands.md`).

**Manifest** — `.lore/test-commands.yml` (or `lore.repos.settings.test_commands`,
settings win): `list` (prints a JSON array of `{id,name,file,startLine,endLine,suite?,spec?}`
descriptors), `run` (takes one test via the `{selector}` placeholder, prints
`{passed, covered:[{file,startLine,endLine}]}` or an lcov/cobertura report),
`coverage_format` (`lcov|cobertura|json`), `cwd` (monorepo subdir). Polyglot
repos declare a list. Absent manifest → graceful fallback to pattern
detection + bulk upload. Schema/loader: `libs/shared/src/domain/test-command-manifest.ts`
(`resolveTestCommandManifest`, `decideTestInterfaceCheck`, `isManifestDeclared`).

**Ingest endpoints** (write-scope bearer auth). Projection is CI-driven, not a
pipeline task (ADR-023): the repo's `lore-ingest.yml` and `lore-tests.yml` run the
portable **lore-code-trace binary**, which posts changed specs, ADRs and test
reports to lore-api's delta route; a test report reaches the graph through
`ingestSpecTrace` → `ingestTestReport`. Idempotent via xid upserts. None of the
three (specs/adrs/tests) is a pipeline task.
- `POST /api/repos/:o/:r/ingest-graph` — retired: answers `410` with what replaced it,
  for workflows written before the delta route.
  `apps/lore-api/src/transport/routes/ingest/ingest-graph.ts`.
- **Test ingest = lore-api's delta route.** The `lore-code-trace` binary runs the repo's suite
  in CI and posts what changed to `POST /api/repos/:o/:r/ingest` (after reading
  `GET /api/repos/:o/:r/ingest-state`), which writes the graph. The Floor's `ci-tests`
  webhook it used to post to went with `apps/floor`. The binary parses json / lcov
  (incl. `TN:`) / cobertura to canonical ranges itself (`apps/lore-code-trace/coverage.go`) —
  the server never parses coverage.

**MCP tools** (`apps/mcp-server/src/index.ts` → `apps/mcp-server/src/transport/tools/spec-trace/`):
`lore_list_tests` / `lore_run_test` (run the manifest commands in the **caller's local
sandbox**) and `query_trace` (live graph reads — proxies `GET /trace/document`,
formats coverage + validated_by/violated). **Trust boundary**: execution only in a trusted sandbox (local dev /
CI / agent pod); the shared GKE server refuses (`executionRefusal`
keyed on `LORE_DB_HOST`) and returns a "run in CI / locally" error.

**Local + CI orchestrator** — the `lore-code-trace` Go binary (`apps/lore-code-trace`):
loads the manifest, runs the full suite, and prints the report (or `--post`s it to
lore-api's delta route). Baked into the mcp image + served at
`GET /dist/lore-code-trace/<os>-<arch>`; each repo's `lore-tests.yml` downloads + runs it.
(Replaced the old `npm run trace:run-tests` CLI + `buildTestReport`.)

**Onboarding** — the onboarding ticket owes a suggested `.lore/test-commands.yml`
+ a per-toolchain `.github/workflows/lore-tests.yml` (authored by the `onboard`
line's agent from `LORE_TESTS_INSTRUCTION`), each only when absent; an
already-configured repo is left untouched. The web UI + `/lore-test-commands` skill surface the
canonical `TEST_COMMAND_SETUP_PROMPT` for developers to run with Claude.

> **Status:** the graph fan-out is **built and live** — `ingestTestReport`
> persists `TestChunk`/`Coverage`/`COVERS`/`validated_by`/`violated` idempotently
> (xid upserts), driven on every push to `main` by `.github/workflows/lore-tests.yml`.
> Remaining (ADR-023, `specs/test-run-trace-binding/`): the run side only sets
> `validated_by`/`violated` when a descriptor carries a `spec` anchor — derived by
> `bindDescriptorsToSpecLinks` from the inline `([validated by](test.ts#Lline))`
> links (`list-tests.mjs` resolves per-`it` lines via `resolveTestLines` first,
> since `vitest list` is line-blind). Plus surfacing the ingest result counts
> (observability) instead of discarding them.

## Agent Memory

MCP memory tools for persistent agent memory:
- **lore_write_memory** — store a key-value memory with optional TTL
- **lore_read_memory** — retrieve a memory by key (supports version history)
- **lore_delete_memory** — soft-delete a memory
- **lore_list_memories** — paginated listing of active memories
- **lore_search_memory** — semantic search across memories and facts (supports `include_invalidated` for historical queries)
- **lore_write_episode** — ingest raw text (conversation, review, observation); auto-extracts facts and updates knowledge graph
- **lore_query_graph** — query the live knowledge graph for entities and relationships
- **lore_assemble_context** — retrieve and assemble context from all sources into a structured, token-budgeted block
- **lore_agent_stats** — health, memory count, episode count, facts, searches, daily breakdown
- **lore_versions** — which build of every Lore part runs (`GET /api/versions`, read from `lore.service_versions`, which lore-api, stations and the lore-mcp gateway write at start, plus the UI's `/api/version`, the floor's `/version` with its live clusters' subsystem, the migrations and what is on the floor, and a bundled laptop adapter's own build)

Memory is stored in the PostgreSQL `memory` schema (tables:
`memories`, `memory_versions`, `facts`, `fact_conflicts`, `episodes`,
`entities`, `edges`, `snapshots`, `shared_pools`, `audit_log`).
File-backed fallback to `~/.lore/memory/` when DB is unavailable.

Facts have temporal validity (`valid_from`/`valid_to`), confidence
tiers (`verified`/`observed`/`inferred`/`stale`), and retrieval
metadata (`retrieval_count`, `last_retrieved_at`, `half_life_days`).
When a new fact contradicts an existing one (cosine similarity >=
0.92), the old fact is automatically invalidated and a conflict
record is stored in `memory.fact_conflicts`. Search returns only
valid facts by default and includes confidence annotations.

Episodes are raw text blobs (conversation turns, code reviews,
observations) that are passively ingested. Facts and knowledge
graph entities are automatically extracted from episodes.

The live knowledge graph (`memory.entities` + `memory.edges`)
tracks entities (services, teams, technologies) and their
relationships. Updated incrementally on every lore_write_episode call.
Replaces the static `graphrag/graph.json` for new deployments.

Fact extraction via configurable LLM (`LORE_FACT_LLM` env:
claude/gemini/vertex/ollama) breaks unstructured text into individually
searchable facts with embeddings. Every model call goes through the
vendor-neutral `LlmProvider` (`libs/shared/src/outbound/llm/`); Vertex is
one adapter among them, and one use can run on its own vendor through
`Llm.for(use)` (`LORE_<USE>_LLM_PROVIDER`, `LORE_<USE>_LLM_MODEL`).

Agent ID resolved from: explicit parameter, `LORE_AGENT_ID` env,
`~/.lore/agent-id` file, or auto-generated UUID.

The MCP adapter holds **no** database pool (ADR-032) — not in stdio mode, not in
the HTTP gateway — so every data operation proxies to `LORE_API_URL`:
`lore_write_memory`/`lore_read_memory`/`lore_search_memory`/`lore_delete_memory`/`lore_list_memories`
(with a `~/.lore/memory/` file fallback), `lore_write_episode`, `lore_query_graph`
(`GET /api/graph`), and `lore_agent_stats` (`GET /api/agent-stats`). Tool handlers
carry exactly one path; a leftover "requires PostgreSQL (LORE_DB_HOST not set)"
branch means the tool is dead, not gated. Local learnings are shared across the
org. AgentDB provides optional local read caching.

## Required Workflow

Every Claude Code session connected to Lore MUST follow this order:

1. **First action**: Call `lore_assemble_context` with a query describing
   the task. This loads conventions, ADRs, memories, facts, and
   graph relationships in one call. Do not skip this.

2. **Before planning or building**: Call `lore_search_memory` to check
   if the problem was already solved or if previous sessions left
   relevant learnings. Search with multiple queries — exact terms,
   likely key names (e.g. `deployment-gotchas-{date}`), and broader
   descriptions. Never assume "no memory exists" after one search.

3. **During work**: Use `lore_search_context` for patterns and history.
   Use `lore_query_graph` to understand entity relationships. A ticket
   with a `priority:*` label hands code to the implementation loop.

4. **Before session ends**: Call `lore_write_memory` with a session
   summary of decisions, corrections, and non-obvious learnings.
   Call `lore_write_episode` with raw observations for passive fact
   extraction.

This workflow is carried by the MCP server's `instructions`
(`SERVER_INSTRUCTIONS`, `apps/mcp-server/src/transport/build-mcp-server.ts`),
which Claude Code delivers every session. The install script configures hooks
that remind agents to follow this order.

## Developer Setup

`npx -y @re-cinq/lore-mcp@latest setup` runs once per machine (`scripts/install.sh` is a shim that runs the same command). It needs Node 22 or newer, `git` and `claude` on the `PATH`, and takes the API address from `LORE_API_URL`, `git config --global lore.api-url`, or asks on the terminal. It configures:
- MCP server (`lore-context`, user scope; serves context for ALL onboarded repos; Claude Code starts the newest published release each session)
- Skills (/lore-feature, /lore-pr), copied to `~/.claude/skills/`
- Hooks and status line scripts in `~/.lore/bin/`, wired into `~/.claude/settings.json` (SessionStart merges settings and prints one line when the installed adapter is behind npm's newest release, `scripts/lore-version-check.mjs`; Stop captures episode)
- Agent ID (~/.lore/agent-id)

No per-repo install needed. The MCP server auto-detects which repo
you're in from the git remote and serves that repo's context.

## Running Locally

```bash
npx -y @re-cinq/lore-mcp@latest setup
```

To run a checkout of Lore itself, bundle it (`npm run prepack -w @re-cinq/lore-mcp`) and run `node apps/mcp-server/dist/index.js setup --local .` from the checkout, which registers that checkout's `apps/mcp-server/dist/index.js`.

The MCP server runs locally via stdio but proxies all operations
(context, memory, pipeline, search) to the GKE backend via
`LORE_API_URL`. The backend must be running for any functionality
beyond the initial install (the install path has no offline mode).

`npm run dev-setup` (`scripts/dev-setup.sh`) is the one-time developer
bootstrap: it checks the toolchain (docker, minikube, kubectl, helm,
claude) and fills the gaps in `.env.local` — the agent LLM credential
(`claude setup-token` → `CLAUDE_CODE_OAUTH_TOKEN`, so laptop runs bill a
subscription rather than org API credit; `ANTHROPIC_API_KEY` wins if both
are set), `GITHUB_TOKEN` and ghcr creds. When
your `gcloud` login can read GCP Secret Manager it offers (never silently)
to import the ghcr pull pair and the GitHub App triple from there, so a
deployer mints no new PATs; `lore-anthropic-api-key` is deliberately never
imported, since an API key outranks the subscription token. It
is interactive and touches nothing outside the machine; all cluster
bootstrap stays in `npm start`, which is why that half can stay
unattended. Already-set values are never overwritten, so re-running is
free.

To run the full stack on your machine instead, `npm start` from the
repo root runs `scripts/dev/start.tsx` (TypeScript under `tsx`, a small `ink`
dashboard on a terminal, plain `[lore]` lines otherwise). It reads one env file,
the root `.env.local`, and `LORE_API_URL` picks the mode: unset or a localhost host
runs everything (docker compose Postgres + Dgraph, the schema, the build, then
lore-api, stations, the skills gateway and web-ui with live reload, plus the floor
when a `re-cinq/floor` checkout sits beside lore); any other host runs only web-ui
against that backend. Ports: web-ui `:3000`, lore-api `:3001`,
skills gateway `:3002`, stations `:3004`, Postgres `:5432`, floor `:8180`. `npm run db:up` / `db:down`
manage the Postgres container on their own; `npm run db:schema` applies
the schema DDL. `scripts/infra/setup-local-schema.sh` bootstraps the
`lore`/`lore_ui` roles, the pgvector extension, and all schemas by
shimming `kubectl`→`docker exec` so the existing `setup-*.sh` scripts
run unmodified against the container (no SQL duplication). It then
applies the `ui-helm/migrations/*.sql` incremental migrations the same
way the GKE Helm hook does — tracked in `lore.schema_migrations`,
filename order, per-file single transaction, skip-if-applied — so
migration-added tables exist locally (local dev has no Helm hook).
`npm start` runs it automatically after Postgres is ready.

Git worktrees: run `scripts/worktree-bootstrap.sh` once per worktree — it
installs `node_modules` and builds the workspace libs so `eslint`/`tsc`
resolve inside the worktree instead of escaping to the main checkout's
(possibly stale) install (#950). The `.claude/settings.json` SessionStart hook
runs it automatically, but only when the checkout has no `node_modules` yet —
first session in a fresh worktree, never again after. After editing
`libs/*/src`, rerun it yourself so package-level `tsc --noEmit` sees the fresh
types (tsc reads `dist`). **Tests never need a build**: every package's vitest
config resolves `@re-cinq/lore-*` imports to the package's `src` through
`tools/vitest/workspace-source.ts` (aliases derived from each export map), so a
change in `libs/shared` is visible to a stations test without rebuilding — the
rebuild is the 950 MB step that OOM-killed agent pods on 2026-09-13.

**No test takes more than 10 seconds, and a unit test gets vitest's 5.** No
timeout as the last argument or `timeout` option of an `it`, `describe` or hook
in the stations, lore-api and mcp-server unit suites, and none above 10 seconds
anywhere (`re-lint/no-test-timeout-override`): a test that needs more is
sitting in a real wait, and the wait is what to remove. The GitHub client's own
waits (a second between two writes, 1, 4 and 9 seconds between the retries of a
failed read) are off in every vitest run: `tools/vitest/github-client-waits.ts`
sets `LORE_GITHUB_CLIENT_WAITS=off`, which `octokitOptions`
(`libs/shared/src/outbound/project/lib/platform-github-auth.ts`) reads, so a
client must be built from `octokitOptions(env)` and a derived environment must
carry that key (`reviewerEnv`, `lore-reviewer.ts`). A suite that does real work
(lore-api's integration suite, the SDK studio check, lore-shared against a live
Dgraph) sets 10 seconds once in its vitest config. A test of a give-up shortens
the wait it is given: a migration's `lock_timeout` runs at 200 ms through
`withShortLockTimeout` (`apps/lore-api/src/integration-tests/short-lock-timeout.ts`).
The one exception, named in `eslint.config.mjs`, writes a 3 MB draft into a live
plan.

**Database-backed tests never use your Postgres by default.** The contract and
integration suites that write to Postgres (and `DELETE`/`TRUNCATE` what they
wrote) take their connection from `testDatabase()` in
`libs/shared/src/lib/test-database.ts` and skip, naming the reason, unless the
environment opts in with `LORE_TEST_DATABASE=1` or a `PGDATABASE` ending in
`_test`. The `localhost:5432` database `npm start` runs is never written by a
test run. To run them, start a throwaway Postgres on another port and point
`PG*` at it (`PGPORT=55432 PGDATABASE=lore_test npm test -w @re-cinq/lore-shared`);
CI opts in on the Postgres services of `test-integration.yml` and
`lore-tests.yml`. A new database-backed suite takes its config from that helper
rather than reading `PG*` with its own defaults. Underneath, every Node
workspace's `vitest` config loads `tools/vitest/test-database-guard.ts`, which
makes a pg client's `connect` fail at once, naming the opt-in, unless
`LORE_TEST_DATABASE=1` or the client names a `_test` database, so a test that
builds its own pool (pg's `localhost:5432` default, a hard-coded host) cannot
reach your database either. lore-api's integration suite
(`npx vitest run --config vitest.integration.config.ts`, the `LORE_DB_*` files
under `apps/lore-api/src/integration-tests/`) stops in its global setup unless
`LORE_TEST_DATABASE=1` or a `LORE_DB_NAME` ending in `_test` opts in.

## GKE Deployment

Five service workloads on GKE (one umbrella chart, `lore-platform`, rendered by Argo CD as application `lore` and spanning a namespace per subchart; `lore-floor` holds only the webhook ingress alias, all that is left of the Floor Lore ran itself):
- PostgreSQL + pgvector: `lore-db` namespace
- Lore API server (remote REST, and the door for GitHub's webhooks): `lore-api` namespace
- lore-mcp gateway (MCP over HTTP for agent pods): `lore-api` namespace
- stations (service stations, `POST /api/stations/{name}`): `lore-stations` namespace
- Web UI: `lore-ui` namespace
- Utopia (deeplethe/utopia): its chart is in re-cinq/utopia; an application beside Lore, not part of it
- Agents run in pods of the external floor (its own controller and cluster agent, namespace `floor`): Lore's `ai-agents` controller and its cluster agent were removed on 2026-10-02

Deployed by Argo CD on `internal-cluster` from `deploy/chart` with
`deploy/clusters/internal-cluster.values.yaml` on every merge to `main`; build
workflows bump the image tags in that file. See `deploy/README.md`. Google Cloud
resources and cluster addons (service accounts, buckets, Secret Manager
containers, ESO and `ClusterSecretStore/gcp-secret-manager`, CNPG operator,
cert-manager, ingress) are owned by re-cinq/infrastructure.

**Secrets** live in Secret Manager in `re-cinq-internal`. A new secret: add its
container to re-cinq/infrastructure `projects/internal/secrets.tf`, add a value
with `gcloud secrets versions add <name> --project re-cinq-internal`, then an
entry under `platform.externalSecrets` in the values file, before (or with) the
`secretKeyRef` that reads it. Rotation is `gcloud secrets versions add` plus the
restart set; `scripts/infra/check-secrets.sh` catches a rotation the pods never
read. See `docs/managing-secrets.md`. Non-secret config is an edit to the
values file.

## Repo Onboarding

Add a repo to Lore via the UI (/onboard) or MCP tool (lore_onboard_repo).
Creates a PR on the target repo with AGENTS.md, PR
template, and CI workflows (the owner authors CLAUDE.md). After merge,
incremental ingestion runs on every push to main via a pipeline task. Repos table: lore.repos.

## Task Pipeline

Tasks created via UI, MCP, or PR trigger agents on GKE.
Pipeline tools: lore_get_pipeline_status,
lore_list_pipeline_tasks, lore_cancel_task, lore_retry_task, lore_list_task_group,
lore_get_task_logs, lore_my_usage.
Task types are agent definitions on the floor; their shipped defaults
are `libs/shared/src/agent-defaults/<name>.md` (frontmatter = settings,
body = prompt), which lore-api seeds onto a floor that holds none of that name:

- **onboard**: a first onboarding needs `write` on the repository and an Update setup (onboarding pull request merged) `admin`, decided on the row read `FOR UPDATE` in the task's transaction by name in any letter case and by GitHub id (`apps/lore-api/src/work/repo/onboard-locked-state.ts`); a first onboarding's request sets no webhook, variable or secret: `enrol` asks lore-api for the webhook as the App (`POST /api/repos/:o/:r/onboarding/webhook`), every App-writing onboard station first re-checks the repository's id, the installation and the starter's `write` (`libs/shared/src/work/onboard/onboard-starter-check.ts`), `enrol` writes the audit rows `onboard_enrol_started` / `onboard_enrol_finished`, and no pull request opens unless CI can reach Lore; the request's decision travels with the run as the start item `first_onboarding`, which `enrol` acts on instead of reading the row again, and a repository GitHub has renamed keeps its row's name for the row, the task, the run and the audit rows while every GitHub call, in the request and in the stations, is made on the name GitHub gives it now (`specs/github-decides-repo-access` FR-697 to FR-714, #4341). It runs on the external floor where one is configured (`libs/assembly-lines/src/floor-pipelines/onboard.yaml`, `specs/external-floor` FR11): lore-api creates the task already running, cuts `lore/onboard/<task8>` and starts the run; `enrol` (labels, the ingest callback: the repo variable `LORE_INGEST_URL` from the stations' `lore-stations.ingestUrl` and the secret `LORE_INGEST_TOKEN`, both rewritten every run; Lore-owned files committed only where they differ, `libs/shared/src/work/onboard/enrol-repo.ts`) → `author` (AGENTS.md, ADRs, spec and PR template from the onboarding ticket, `onboardTicketBody`) → `open-pr` (the ONE PR, recorded as `lore.repos.onboarding_pr_url`) → `await-ci` ⇄ `fix-ci` (a human station the pr-ready-check sweep answers, `apps/stations/src/work/pr-ready-check/floor-ci-wait.ts`) → `request-review`; the `run-settled` station settles the task. A branch with nothing new opens no PR: `open-pr` answers `changes_requested` and `start-ingest` (`apps/stations/src/onboard/start-ingest/`) ends the run. It and merge-check, when an onboarding PR merges, call `startFirstIngest` (`libs/shared/src/work/onboard/start-first-ingest.ts`), which enables a disabled `lore-ingest.yml` / `lore-tests.yml` and dispatches both on the default branch (the App needs Actions: Read and write; what it cannot start is an audited gap). The web UI's one **Update setup** action re-onboards (`reonboard: true`); no one sets a repo's ingest secret or variable by hand. `enrol` also appends a CODEOWNERS entry for each of `.lore/agents/`, `.lore/skills/` and `.lore/lines/` that no row owns yet, owned by the owners of `CLAUDE.md` (`withPackOwners`, `libs/shared/src/domain/pack-codeowners.ts`, `specs/repo-packs` FR-RP-25); a repository with no CODEOWNERS gets none.


There is no `implementation`, `general` or `spec-task` task type any more (#2328, #2329, and spec-task on 2026-10-07 with the executor that dispatched it, `specs/external-floor` FR15.0 — migration 0105 cancelled the rows nothing could reach): their assembly lines, their recipes (`implementation-tdd` with them) and their `lore.agent_definitions` rows (migration 0094) are deleted. There is no default type either: creating a task with no type, or with either of those, is refused with a pointer to the implementation loop (`namedTaskType`, `libs/shared/src/domain/task-types/retired-task-types.ts`). Code is implemented from a ticket in the repository's backlog: an issue with a `priority:*` label, which a `lore` or `lore:implementation` label also gives it (`queueTicket`, `libs/shared/src/work/backlog/queue-ticket.ts`). A plan's spec-tasks run on the same loop.

No task is created from a description at all since 2026-10-02 (`specs/external-floor` FR16.7): `feature-request`, `feature-finalize`, `runbook`, `review` and `gap-fill` are refused like the two above, each with where its work goes (the backlog, a plan, or the review every pull request already gets). `POST /api/task` only acts on an existing task, Slack's `/lore` keeps `retry`, and the web UI has no create-task form. `lore_create_pipeline_task` still exists and reports that refusal; its removal follows.

Work runs as a run of a line on the **external floor** (ADR-049): a pipeline
file under `libs/assembly-lines/src/floor-pipelines/` names the line, its
stations and its agents; the floor's own cluster agent runs each agent in a
pod, and Lore's stations (`apps/stations/src/`, written with
`@re-cinq/floor-station`) do the deterministic steps: open the pull request,
wait for CI, post the review, settle the task. Lore's own Floor, whose worker
dispatched one `Agent` custom resource per task and whose watcher opened the
pull request, was deleted on 2026-10-02.

**Deterministic validation** (Minions-inspired): After the agent
edits code, the runner detects repo tooling (package.json, go.mod,
pyproject.toml, Cargo.toml) and runs lint/typecheck as mandatory
pipeline stages. This happens in the GKE runner (`entrypoint.sh`); the local runner (`monitorTask`) was removed on 2026-11-13. Validation is scoped to changed
files to avoid false positives from pre-existing issues.

**No pre-run context hydration** (removed 2026-08-28): every run starts
cold and assembles its own context. The dispatch-time `/api/context`
fetch needed `LORE_INGEST_TOKEN`, which never leaves the central
cluster, so it made a central run and a satellite run of the same
recipe open differently. The `{context}` slot every recipe declares is
now filled with the constant `CONTEXT_BOOTSTRAP`
(`libs/shared/src/domain/agents/recipe-prompt.ts`) — an instruction to call
`lore_assemble_context` first. The parameter is always present:
`renderPrompt` leaves an unmatched placeholder intact, so omitting it
would ship the literal `{context}` to the model. **The LLM template is
`{prompt}` + `{context}`, never the recipe body** (2026-09-13, #2051): the
Floor renders the recipe from the resolved `lore.agent_definitions` row
(`renderNodePrompt`, project → org → yaml) and appends the CI verdict,
failure and round hand-off blocks into the CR parameter `prompt`; the old
template rendered `{description}` and silently dropped every block. That renderer went with `apps/floor`: on the external floor a pipeline file
only names its agents (`libs/assembly-lines/src/floor-pipelines/`); each agent's whole seed definition is `libs/shared/src/agent-defaults/<agent definition>.md`, frontmatter = the floor `settings` (`model`, `model_fallback`, `image`, `timeout_minutes`, `prices`, `config`), body = prompt, which seeds the floor once, after which the floor's copy is the one that runs (`withAgentDefinitions`, `libs/shared/src/outbound/project/agents/pipeline-agents.ts`).

**Live agent MCP access**: this is the only context path now; agent *pods* get a
**live, scoped** Lore MCP for the whole run via the shared `lore-mcp` HTTP
gateway. Each shipped agent definition that reaches Lore
carries `config.mcp_servers: [{ name: lore, transport: http, url: ${LORE_MCP_URL}, visit_token: { audience: lore, scopes: [context:read, context:write] } }]` with no `headers_secret` or `disallowed_tools`, while the gateway (`LORE_MCP_SERVER_MODE=agent`) omits `lore_create_pipeline_task` and the laptop-only tools; the ai-agent-subsystem
controller renders it into `claude --mcp-config`; for a Gemini run the init merges
them into gemini-cli's user settings (`/agent/.gemini/settings.json`, subsystem v0.11.3:
the system-scope file v0.11.2 used is refused for a uid-1000 directory, so every Gemini
pod before 2026-09-23 ran with 0 tools). The pod can search
memory/context and record targeted memory throughout the run. The
gateway is reachable at a public `:443` host because the `agent-job-egress`
NetworkPolicy allows only public `:443` egress.

**Subdirectory convention rules**: `.claude/rules/*.md` files are
loaded conditionally during context assembly based on task query
keywords. All four templates include a `rules` source at priority 1.

**Slack integration**: the `/lore` slash command retries a failed task
(`/lore retry <task_id>`) and creates none. Channel-to-repo mapping in
`lore.repos.settings.slack_channel_id`. Watcher posts PR links,
issue links, and failure messages back to the originating channel
via `LORE_SLACK_BOT_TOKEN`.

**Passive memory capture**: MCP server tracks all tool calls in
memory (session-tracker.ts). On exit, dumps to
`~/.lore/last-session.json`. Stop hook POSTs to
`/api/session-summary` for automatic episode + fact extraction.
No agent cooperation needed.

**Post-run episodes**: when a floor run settles, the `run-settled` station
posts one episode to `POST /api/session-summary` (agent `floor/<line>`): the
run's line, repository, outcome, reason and pull request, then what each agent
visit produced (a blob read as its output's result text) or its error, each
value cut at 1,000 characters and the episode at 4,000
(`apps/stations/src/code-review/run-settled/run-episode.ts`, `specs/external-floor`
FR5.10). The route stores it and extracts its facts and graph entities. A
cancelled run and a run no agent worked on write nothing. The old Floor's
per-run episode went with `apps/floor` on 2026-10-02 and nothing replaced it
until 2026-10-16. `merge-check` still writes a curated episode for a PR closed
without merge (`episode-writer.ts`).

**Importance-based memory decay**: Daily job scores memories 0-10
using half-life decay model (`strength = 0.5^(age / half_life_days)`).
Retrieval count and confidence tier factor into scoring. Evicts
lowest-scoring when agent exceeds 500 memories. Transitions
unretrieved facts to `stale` confidence after 30 days. Also cleans
up invalidated facts older than 30 days beyond 2000 cap.

**Automatic consolidation**: Daily job groups recent facts (7-day
lookback) by repo and calls Haiku to extract higher-level patterns.
Stored as `consolidated/{repo}/{timestamp}` memories.

**Privacy filtering**: All memory writes (episodes, memories) pass
through `sanitizeContent()` / `redactSecrets()` to strip API keys,
JWTs, private keys, connection strings, and bearer tokens before
storage in the org-wide database.

**API security**: Centralized auth in `routes.ts` — every `/api/*`
route enforces bearer token validation before dispatch. Supports
legacy single token (`LORE_INGEST_TOKEN`, full access), per-client
scoped tokens (`pipeline.api_tokens` table with SHA-256 hashes) and a
person's web session token, 8 hours unless the Settings page says longer (`kind = 'user'` in the same table,
minted by `POST /api/auth/redeem`, ADR-053).
Scopes: read, write, task, webhook, admin. Token management via
`/api/tokens` endpoint. Webhooks (GitHub, Slack) use their own HMAC
signature verification. Rate limiting: 30/min webhooks, 60/min task
ops, 200/min other (in-memory sliding window). 1MB body size limit.
**A repository's CI token is revoked only after a newer one has been used**
(#4342, `specs/machine-callers-own-credentials` FR-692 to FR-696): on a
token-mode install a mint the stations ask for with `LORE_STATION_TOKEN`
revokes nothing (`rotateRepoCiToken`), and the lookup revokes a repository's
CI tokens minted before one that authenticates and was handed to no person,
once they are 24 hours old and 24 hours idle. `pipeline.api_tokens.handed_to_person`
(migration 0158; the index of a repository's active CI tokens is migration
0159) is true only for a token minted at a person's request, whose mint
revokes the earlier handed tokens and whose use revokes nothing; false, the
default, is every other token, the rows of an older lore-api included
(`apps/lore-api/src/transport/http/ci-token-superseded.ts`). A mint on the
shared token, and every mint on an identity install, revokes at once as
before.

**Job pod security**: Pods run as non-root (uid 1000), drop all
Linux capabilities, disallow privilege escalation. NetworkPolicy
restricts egress to DNS + HTTPS + internal Lore API only.

**Context freshness**: `lore_assemble_context` warns when repo context
is stale (>7 days since last ingest) or missing (first-run welcome
with suggested actions). Statusline shows `⚠ stale` indicator.
`/api/repo-status` includes `last_ingested_at` and `stale` flag.

**Cross-repo context**: Repos can link to specific other repos via
`settings.cross_repo_repos` (configured in settings UI). When
enabled, `lore_assemble_context` searches the linked repos for relevant
context. Links are bidirectional — adding repo B from repo A's
settings auto-adds repo A to repo B's list. A repo can also link Utopia knowledge bases no onboarded repository mirrors
(`settings.cross_repo_kbs`, `{kb_id, name}`, one-way), picked on the same card from
`GET /api/repos/:o/:r/utopia/linkable-bases` (repository level `write`); the Utopia arm's
`cross_repo` section searches each whole (`specs/utopia-graph-mirror` FR13.12d/e).

**Agent definitions live on the floor** (#3995): the floor is their only store. `FloorAgentDefs` (`libs/shared/src/outbound/project/agents/agent-defs-floor.ts`) is the `agentDefs` port in lore-api, reading the floor's latest version merged with the repository's `variants` entry and writing new versions only for the pack syncs (the org default = `settings`, written by `updateOrg`; a repo's override = its variant, written by `replaceVariant` from the repository's `.lore/agents/` folder, `syncRepoPack`, every put read back); a repository's Agents tab lists its resolved definitions with no editor, and `POST`, `PUT` and `DELETE` under `/api/repos/:o/:r/agent-definitions` answer `410` naming `.lore/agents/<name>.md` (no web UI or API write changes a repository's agent); `/agents` lists the org defaults with no editor, and `PUT` and `DELETE /api/agent-definitions/{name}` answer `410` (an install changes an org default through its organisation pack, `LORE_PACK_REPO`; with no pack it runs the agents Lore ships). An agent is declared once in the repo, in its md file (`libs/shared/src/agent-defaults/<name>.md`, frontmatter = the floor settings: `model`, `model_fallback`, `image`, `timeout_minutes`, `prices`, `config`; body = prompt; `model_fallback`, stored as the floor's `modelFallback`, is the model the subsystem reruns a failed visit on once, `specs/lore-agents` FR-FALLBACK); a pipeline file only names it from a station. Boot seeds an agent from that file only when the floor holds none of that name, so a deploy never overwrites a saved agent; to change a shipped agent, put it in the organisation pack, or ship the md change with a floor migration: a file under `apps/lore-api/src/work/floor/migrations/` whose one line per agent is `updatePrompt(agent, file)` (or `updateTimeout` / `updateSkills` / `updateModel` / `updateModelFallback`), run once at boot after seeding and recorded in `lore.schema_migrations` as `floor/<file>`. The `lore.agent_definitions` table is gone (migration 0122): the per-repo overrides it held were moved onto the floor as variants once, on 2026-10-31. Without a floor, a process with `LORE_API_URL` reads through `AgentDefsHttp`, and anything else, lore-api included, has nothing to read: `NoFloorAgentDefs` refuses every read and lore-api answers a read or a write `503 no_floor`; the md files only seed the floor. **Skill models follow the agent**: an agent's flag `adjust_skill_models` (on by default; off is `config.skills_source` ending in `/verbatim` in the agent's definition or `.lore/agents/` file) (`libs/shared/src/domain/agents/skills-source.ts`), which makes the registry skip the model-line drop. **Each `/agents` card has a presence dot** (`specs/lore-agents` FR-PRESENCE): green when every cluster holds the latest version, yellow when not yet, red when none, read from `GET /api/agent-definitions/presence`, which relays the floor; the floor pushes a new version to every cluster as one acked `agent_definition.changed` event per cluster and adopts a prompt edited by hand in kube.

**Progressive trust**: `settings.trust.level` controls which task
types are allowed per repo: docs (gap-fill/runbook/onboard +
feature-planning), tests (+review), implementation
(+implementation-loop/feature-request), full (all). `onboard` is
allowed at every tier — duplicate protection lives in the onboard
route's own guard, not the trust ladder. Auto-promotes after 3
successful merges at current level. Defaults to `implementation`
for backward compatibility.

**Task groups**: `task_group_id` on pipeline tasks coordinates
multi-repo features.
`lore_list_task_group` tool shows all tasks in a group with completion
status. When all tasks in a group merge, a summary episode is written.

**PR outcome feedback**: `merge-check` job captures PR stats on
merge (files changed, time to merge, review comments) and writes
curated episodes. Detects closed-without-merge as rejection signal.
Tracks aggregate `outcome_stats` per repo. On merge, boosts
`half_life_days` (+5) on facts/memories that contributed to the
task's context. On rejection, penalizes (-3, min 7). Contributing
refs tracked via `pipeline.tasks.context_refs` JSONB column.

**Retrieval strengthening**: Every `lore_search_memory` call
asynchronously increments `retrieval_count`, updates
`last_retrieved_at`, and extends `half_life_days` (+2, cap 365)
on returned facts and memories. Stale facts revive to `observed`
on retrieval. Fire-and-forget — adds zero latency to search.

**Confidence tiers**: Facts carry a `confidence` column:
`verified` (human-confirmed), `observed` (episode-sourced, default),
`inferred` (memory-sourced), `stale` (unretrieved for 30+ days).
Assembled context and search results include confidence annotations.
Stale facts get a -1 importance penalty.

**Conflict surfacing**: Contradiction detection records conflicts
in `memory.fact_conflicts` before invalidating. Context assembly
prefixes `[CONFLICT]` on facts with recent (7-day) conflicts,
giving agents visibility into disputed knowledge.

**Transfer scoring**: Cross-repo context is filtered by transfer
score — portable keywords (error, pattern, gotcha, convention)
boost score, local keywords (config, deploy, url, auth, secret)
reduce it. Only facts scoring >= 0.5 pass through. Prevents
repo-specific configuration from polluting other repos.

**Production awareness**: `settings.incidents` array (populated via
`/api/webhook/incident` for PagerDuty/Opsgenie) surfaces recent
incidents in `lore_assemble_context` at priority 1.

**Developer tools**: `lore_get_task_logs` MCP tool reads a task's
execution transcript (no UI needed). `lore_my_usage` shows per-developer
token usage (today/7-day/30-day). `lore_get_ci_failures` / `lore_get_ci_job_log`
(`apps/mcp-server/src/transport/tools/ci/get-ci-failures.ts` + `get-ci-job-log.ts`, served to agent pods too)
report what CI said about the checked-out branch — judged sha, verdict, each
failed check's annotations/steps/log tail — and one job's log tail, via
`GET /api/repos/:o/:r/ci-failures` and `/ci-jobs/:job_id/log`; a pod reads
the verdict instead of reproducing the build (run 997026f5 died at 1Gi doing that). `lore_list_runs`, `lore_get_run`, `lore_get_run_node_logs`, `lore_get_run_transcript`, `lore_get_run_assets` and `lore_get_run_blob` (`apps/mcp-server/src/transport/tools/runs/`, on laptops and the agent gateway, #4717) read an assembly-line run through lore-api's run routes: its visits, a visit's log, the agent turns, the bag and its blobs; `lore_retry_station` runs one station again, refused on the gateway for a run still queued or running so an agent cannot restart its own.

**Autonomous review** (opt-in per repo via `auto_review` setting): every
open pull request is reviewed by the `code-review` line on the external
floor, and a request for changes from a trusted reviewer is answered on the
pull request by `code-review-reply` (see External floor above). The Floor
watcher's own loop (a review task per pull request it opened, then an
`implementation` fix task on changes requested) was removed on 2026-10-01
with that task type. The task page's "Give Feedback" form went on 2026-10-02 with the
feature-request task type.

**Event bus** (ADR-015, ADR-044): every trigger flows through one
`pipeline.events` table. What comes from outside arrives on **lore-api**'s
`POST /api/webhook/github` (HMAC-verified, mapped to `github.*` events); the
public `/api/events` URL is unchanged, the ingress rewrites it onto that route,
and lore-api writes `pipeline.events` on its own pool (the event-router that
once owned this was folded into lore-api on 2026-10-02, ADR-044 amendment). The
**stations service** writes the cron ticks (`cron.<job>.tick`,
`libs/shared/src/work/scheduler/`) on its own pool and
drains its own subscription (`apps/stations/src/events/`): a claim with
`FOR UPDATE SKIP LOCKED`, dispatch by `event_name`, retry with backoff, then
dead-letter. It also keeps the bus: the reaper that returns stuck deliveries
and the `bus-prune` and `telemetry-prune` sweeps
(`libs/shared/src/work/housekeeping/`). Lore's own Floor, which was the bus's
first consumer and scheduler, was deleted on 2026-10-02 (`specs/external-floor`
FR16); its subscription was removed by migration 0095. A tick's work is a
stations sweep (`apps/stations/src/work/*/manifest.ts` declares the event) or
a run started on the external floor. The single-operation jobs (memory TTL,
importance decay, cost syncs, consolidation) are stations sweeps posted to by
courier CronJobs (`stations-helm` `courierJobs`). The detection family
(`gap_detection`, `spec_drift`, `spec_coverage_validate`,
`spec_coverage_backfill`) is gone (FR16.6): `spec-upkeep` on the external
floor fixes drift and adds links; gap detection is to be rebuilt (#2333).

**Prompt caching on agent LLM calls**: the Anthropic provider
(`libs/shared/src/outbound/llm/anthropic-provider.ts`, behind the `Llm` abstraction) uses
`getCacheControl(jobName)` from `libs/shared/src/outbound/llm/prompt-cache.ts` to place two cache breakpoints per request —
one on the system block, one on the tool schema — so a tool-schema
edit cannot bust the system cache and vice versa. The helper returns
`{type: "ephemeral", ttl: "1h"}` for jobs in the `LORE_CACHE_1H_JOBS`
allowlist (default: `auto-curation`, `review_reactor`,
`fact-extraction`, `graph-extraction`) and `{type: "ephemeral"}` (5m)
otherwise. Special values: `none` disables 1h everywhere, `*`
enables it for every job. Eligibility is latched once at module load
to prevent mid-process toggles from busting the server-side cache.
Each call hashes (djb2) the system + tools prefix, compares to the
last call for the same `jobName`, and emits `cache hit | first-call |
break:system | break:tools | break:ttl(42m)` on the existing log
line. `response.usage.cache_*` feeds cost accounting (1.25x writes,
0.1x reads). MCP-side raw fetches (facts.ts, graph extraction) have
static prefixes below Haiku's 2048-token cache minimum so caching
there would not trigger and is not attempted. Default
`assembleContext` budget is 8K tokens (research template keeps 16K;
implementation / review / default cap at 8K); the `lore_assemble_context`
MCP tool's `max_tokens` parameter default is also 8K.

- Every task creates a GitHub Issue on the target repo (`lore-managed` label). Issues get status comments and are closed when the PR is created. The PR remains the canonical artifact; cross-reference is via the `Lore-Task: <uuid>` trailer in the PR body.
- Optional approval gates: tasks can require a human to add an `approved` label on the GitHub Issue before processing. Configured via settings UI or `lore.settings` table.

**Dark Factory mode is gone** (ADR-016 is the design record). The per-repo `lore.repos.settings.dark_factory` block, the `task_overrides` beside it, the settings route (`/api/repos/:o/:r/settings/dark-factory`), the Dark Factory tab and the notify routing were deleted on 2026-10-02 with `apps/floor`, their only reader; migration 0096 strips the block from every repo. `PUT /api/repos/:o/:r/settings` refuses a patch that carries `dark_factory`. What outlived it:
- Trailers: every Lore-authored commit carries `Lore-Task:` (and the stage trailers where a station writes them), the audit substrate that outlived the branch-as-state resume.
- **Run records.** `pipeline.assembly_runs` and `pipeline.station_runs` hold the runs Lore's own Floor walked, kept as history: the run page reads them through lore-api, with their turns, events and stored node logs (`specs/external-floor` FR16.9). A run on the external floor lives in the floor and is read through `@re-cinq/floor-client`.
- **The auto-merge loop** (2026-10-23, `specs/protected-branch-merge`, ADR-051 amendment): with `auto_merge.enabled` on, the stations sweep `auto-merge-tick` (`cron.auto_merge.tick`, every 5 min) starts one `auto-merge` floor run (`libs/assembly-lines/src/floor-pipelines/auto-merge.yaml`) per open, non-draft, same-repo PR whose `lore/code-review` check passed, any author; a pull request a run already worked on its head is taken again only after a push, or 60 minutes after an attempt that failed for a reason outside it (`failedOutsidePull`, `libs/shared/src/domain/loops/merge-outside-failure.ts`: the App's missing Administration read, the loop switched off, the approve station itself erroring). `await-merge` is a human station the `pr-ready-check` sweep answers (`work/pr-ready-check/decide-merge-ready.ts`, `merge-readers.ts`): red CI, a conflict, an open review thread, a review not yet approved on the head and `min_age_hours` each hold the wait; **the loop fixes nothing** (the `auto-merge-fix` agent went on 2026-10-23: a loop pull request is the implementation loop's to rebase and repair, a person's is the person's). `approve` (`apps/stations/src/auto-merge/`) approves as the lore-reviewer App (`LORE_REVIEWER_APP_*`) or else Lore's own App (never on Lore's own PR, which parks), arming native auto-merge first on a branch whose rule asks for an approval and merging itself on one that asks for none, unless a CODEOWNERS path is touched. Lore's review (post-review) arms nothing. `pipeline.audit_log` holds no `auto_merge_decision` row, because none was ever written.
