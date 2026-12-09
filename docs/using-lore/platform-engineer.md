# Platform Engineer Guide

**For the people who operate Lore for their org.** This guide covers the day-to-day of running the platform: onboarding repos, tuning per-repo and global settings, watching the pipeline, reading analytics, and the API security model. For first-time deployment of the backend itself, see [Install Lore](../install/README.md).

If you're standing up Lore for the first time, deploy the backend first, then come back here to onboard your repos.

---

## Tasks via the Web UI or API

Work runs as a run of an assembly line on the external floor ([re-cinq/floor](https://github.com/re-cinq/floor)): the floor's own cluster agent runs each agent in a pod, and Lore's stations service does the deterministic steps. Lore holds no Kubernetes client of its own.

<p align="center"><img src="../../badges/flow2-webui.svg" width="600" alt="Tasks via Web UI or API" /></p>

## Onboard a repo

Onboarding opens one PR on the target repo. Lore commits its own workflows and templates on the branch, then an agent reads the repo and writes the files that are missing. A file the repo already has is left alone, except Lore's own files, which are brought up to date. It is safe to run against a repo that already has some of these files.

Who can do it: a person with write access to the repository can onboard it for the first time, as long as the Lore GitHub App is installed on it. Onboarding it again ("Update setup"), once its onboarding PR has merged, needs an administrator of the repository.

**Via the UI:**

1. Go to `LORE_UI_DOMAIN/onboard`
2. Enter `owner/repo` (e.g. `re-cinq/my-service`)
3. Click **Onboard Repository**
4. Lore creates the dispatch labels and the webhook and sets the repo's ingest variables and secret (`LORE_INGEST_URL`, `LORE_CI_AUTH`, `LORE_INGEST_TOKEN`), before the PR opens. Nobody sets them by hand; re-onboarding ("Update setup") rewrites them. On a first onboarding, no PR is opened when the variables, or the secret on an install with a key per repository, could not be set: the run fails and says what is missing. A repository renamed on GitHub while its onboarding is running makes that run fail, possibly with its PR already open: close that PR and onboard the repository again under its new name
5. Lore commits its own files on the onboarding branch, and the agent writes the rest (tables below)
6. A PR appears on the target repo. Anything Lore could not set is listed in it. Review and merge it

**When the onboarding run fails.** The repo's Loops tab says "Onboarding failed: <reason>", with a button that runs onboarding again. If you open and merge the onboarding PR by hand instead, from a branch named `lore/onboard/<anything>`, Lore notices it within a minute, records that PR as the repo's onboarding PR and starts the first ingest. A repo set up entirely by hand, with no such PR, is marked onboarded by an admin from its Settings page ("This repository is onboarded"); `pipeline.audit_log` records who did it, as `repo_marked_onboarded`.

**Via the CLI:**

```bash
claude "onboard re-cinq/my-service to lore"
```

For repos not yet onboarded, developers can still ingest specific files manually:

```bash
claude "ingest CLAUDE.md and the ADRs into Lore"
```

**Committed by Lore** (the same content for every repo, before the agent runs):

| File | Purpose | When |
|------|---------|------|
| `.github/workflows/lore-ingest.yml` | Push-triggered context ingestion | Always; rewritten when it differs from Lore's copy |
| `.github/workflows/lore-trace-impact.yml` | Spec impact check on every pull request | Always; rewritten when it differs from Lore's copy |
| `.github/ISSUE_TEMPLATE/lore-implementation.yml`, `lore-review.yml`, `lore-general.yml` | Issue forms for Lore | Always; rewritten when they differ from Lore's copy |
| `.github/ISSUE_TEMPLATE/config.yml` | Issue template chooser | Only when absent |
| `.claude/settings.json` | SessionStart hook that tells Claude Code to call `lore_assemble_context` first | Only when absent |

**Written by the agent** (each only when the repo does not have it yet):

| File | Purpose |
|------|---------|
| `AGENTS.md` | Context loading order, workflow commands, conventions for AI agents |
| `adrs/ADR-*.md` | Starter ADRs inferred from the codebase, only when the repo has no `adrs/` or `docs/` directory |
| `.specify/spec.md` | A system specification describing what the repo does today |
| `.github/PULL_REQUEST_TEMPLATE.md` | Structured PR template (Why, Alternatives, ADRs) |
| `.github/workflows/pr-description-check.yml` | CI enforcing PR description quality |
| `.lore/test-commands.yml` | Suggested test-command manifest, only when the repo declares none |
| `.github/workflows/lore-tests.yml` | Runs the repo's tests and posts the results to Lore |

Onboarding never writes `CLAUDE.md`: the repo's owners author it.

The ingest variable and secret are set before the PR opens, so the last onboarding station dispatches the ingest workflows to start the first ingestion at once (merge-check does it again when the PR merges), and every later push to `main` ingests incrementally. This needs the GitHub App's Actions permission set to Read and write; without it the station reports a gap.

After a release that changes `lore-ingest.yml`, Lore opens a pull request, "Update Lore workflows", in every onboarded repo whose copy is missing or out of date, within a few hours and 25 repos an hour. Someone with write access merges it. To skip the wait for one repo, press **Update workflows** on its overview page; that needs write access to the repo, not admin.

## Monitor the pipeline

**Web UI** (`LORE_UI_DOMAIN`):

- The **Pipeline** page shows all tasks with status, PR links, and live PR state badges
- The **task detail** page streams live agent output in a terminal-style log viewer (polls every 10s while running)
- The **repo** view shows context, active tasks, and memory for each repo
- The **search** page queries across all onboarded repos

**Agent health** endpoint:

```bash
curl https://LORE_API_DOMAIN/healthz
# Unauthenticated: returns {"status":"ok"}
# Authenticated: adds database status and task counts
```

LLM usage is tracked per task in the `pipeline.llm_calls` table (model, tokens, duration).

## Analytics

The analytics dashboard at `LORE_UI_DOMAIN/analytics` shows:

- Task summary by status (total, succeeded, failed, active)
- Retrieval performance (p50/p95/p99 latency per MCP tool, 200ms threshold)
- Token usage by task type and by repo
- Daily usage trend (LLM calls, input/output tokens)
- Scheduled job run history

Additional pages:

- `/episodes` — browse ingested episodes with a source filter and fact counts
- `/graph` — explore knowledge graph entities, relationships, and temporal validity

The same data is available programmatically via the `lore_get_analytics` MCP tool.

## Per-repo settings

Each onboarded repo has configurable settings at `LORE_UI_DOMAIN/repos/{owner}/{repo}/settings`:

| Setting | What it does |
|---------|-------------|
| **Team** | Groups repos for schema-level context isolation |
| **Task Types** | Allowed task types (comma-separated) |
| **Slack Channel** | Maps a Slack channel for `/lore` command dispatch |
| **Dispatch Label** | GitHub label that triggers task creation (default: `lore`) |
| **Trust Level** | One of four levels, `docs` → `tests` → `implementation` → `full`. Each level allows more task types; these are level names, not task types. Auto-promotes after 3 successful merges |
| **Auto-review** | Automatically review agent PRs against conventions |
| **Cross-repo context** | Multi-select: which other repos to include in context assembly. Links are bidirectional |

## Global settings

Platform configuration lives at `LORE_UI_DOMAIN/settings`:

- **API URL** — the external Lore API endpoint (`LORE_API_URL`); the local MCP adapter proxies every operation to it
- **Ingest Token** — shared auth token for API calls (legacy single-token mode). Onboarding writes each repo's `LORE_INGEST_TOKEN` secret and `LORE_INGEST_URL` variable
- **Update setup** — on the home page, for onboarded repos whose ingest or spec-impact workflow is missing or stale: re-onboards each one, which rewrites the variable and secret, opens a PR only for Lore files that differ, and starts the ingest workflows. It needs admin on the repo
- **Update workflows** — on a repo's overview page, for a person with write access, while its ingest workflow is missing or stale: asks Lore to open the PR with the current `lore-ingest.yml` now. It sets no variable, secret or webhook
- **Dev Install Command** — copy-paste for new developer onboarding
- **Approval Gates** — require human approval before agents process tasks (per-repo or global)

## Agents and their models

`LORE_UI_DOMAIN/agents` lists every agent definition. Each card's dot says whether the clusters run its latest version: green on every cluster, yellow not yet on every one, red on none. The dot is also red, and its tooltip starts with "Model <id> is not available on any cluster", when the model catalogs of the live clusters show the agent's model cannot run there: no key the cluster holds lists it, or on Foundry no deployment answers to it. Runs of that agent fail at once with `agent <name> names model <model>, which no cluster can run`, and no pod starts.

The agent form's model picker marks a model "not listed on any cluster" when the catalogs are verified and none lists it. Not verified means the catalogs could not tell: the subsystem's catalog is off, has not refreshed yet, or a key could not be read. Nothing is blocked or marked then. `kubectl get mc default -n <agents namespace> -o yaml` shows a cluster's catalog.

## API security

All `/api/*` endpoints require bearer token auth, enforced centrally in the router. Two token types:

| Type | Format | Scope | Use case |
|------|--------|-------|----------|
| **Legacy token** | `LORE_INGEST_TOKEN` env var | Full access | Backward compat, `install.sh` setup |
| **Per-client token** | `lore_<64 hex chars>` | Scoped (read/write/task/webhook/admin) | CI, integrations, per-developer |

Manage per-client tokens via `/api/tokens` (admin-only). Rate limits: 30/min webhooks, 60/min task ops, 200/min other.

A service or script of your own calls the API through `@re-cinq/lore-sdk`, the typed client on npm. Give it a per-client token with the scopes its calls need: [Install and authenticate](https://re-cinq.github.io/lore/sdk/install/) lists the scope of each call.

## Set up Slack

1. Create a Slack app from `scripts/slack-app-manifest.yaml`
2. Store the signing secret and bot token in GCP Secret Manager (`lore-slack-signing-secret`, `lore-slack-bot-token`) — see [managing-secrets.md](../managing-secrets.md)
3. `terraform apply` to sync secrets via ESO
4. Map channels to repos: `UPDATE lore.repos SET settings = settings || '{"slack_channel_id":"C..."}'`
5. Invite the bot to each channel

Developers then use `/lore` in those channels — see the [Developer Guide](developer.md#dispatch-from-slack).

## Dark Factory mode

There is no Dark Factory mode to switch on. It was a per-repo settings block (`dark_factory`: enabled, issue creation, auto-merge paths, review mode, notify channels) read by the assembly-line engine Lore ran itself. That engine was deleted on 2026-10-02 (ADR-049, epic #2342) and the settings went with it: the settings route, the Dark Factory tab and the stored block. Every assembly line now runs on the external floor, pull requests are merged by people, and no repository ever had the block set.

Two things outlived it. Every Lore-authored commit still carries the `Lore-Task:` trailer. The two-key approval ceremony (admin scope plus an open pull request labeled `dark-factory-approval` by a CODEOWNER) still guards a custom agent image (`specs/two-key-approval`). The design record is ADR-016 and `specs/6-dark-factory/`.

---

## See also

- [Install Lore](../install/README.md) — deploy the Lore backend on a Kubernetes cluster (do this first).
- [Developer Guide](developer.md) — what your developers experience once a repo is onboarded.
- [Architecture](../building-lore/architecture.md) and [Scheduled Jobs](../building-lore/scheduled-jobs.md) — how the platform works internally.
- [Back to README](../../README.md)
