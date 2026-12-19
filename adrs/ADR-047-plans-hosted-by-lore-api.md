---
adr_number: 47
title: "Plans are hosted by lore-api through planning-station"
status: in progress
date: 2026-09-21
deciders: ["Bogdan Szabo"]
domains: [feature-planning, lore-api, web-ui, infrastructure]
---

# ADR-047: Plans are hosted by lore-api through planning-station

This ADR records why a feature is now planned in a collaborative plan document hosted inside lore-api by the [re-cinq/planning-station](https://github.com/re-cinq/planning-station) packages, how lore installs them, and what hosting a live document in lore-api costs.

## Context

Feature planning ([`specs/7-feature-planning`](../specs/7-feature-planning/spec.md)) was a wizard over `lore.features`: one person typed direction per section, the planning agent regenerated the whole gap analysis every round, and nobody else could work on the draft at the same time.

planning-station ships that drafting step as four packages. `planning-document` is the plan contract. `planning-yjs` bridges it to Yjs. `planning-editor` is a React editor with presence and per-section Refine. `planning-sync` is a server that hosts the live document behind one `PlanStore` port and one `CollabAuthenticator` port, and mounts on the host's own hapi server. The packages are not on a registry.

## Decision

- lore-api hosts plans: it registers `@re-cinq/planning-sync` on its own hapi server, so `/api/plans/*` and the collaboration socket at `/api/plans/collab` share lore-api's process, port and ingress ([validated by creates a plan with a write token and reads back its feature sections @0775cd41](../apps/lore-api/src/integration-tests/plan-routes.test.ts#L139)).
- Plans are stored in `lore.plans`, `lore.plan_state` and `lore.plan_versions` by lore-api's `pgPlanStore`, which must pass planning-sync's own `checkPlanStore` ([validated by @b1661262](../apps/lore-api/src/integration-tests/plan-store.test.ts#L24)).
- The library's routes carry no auth of their own, so lore-api holds every `/api/plans` call to its bearer tokens: any valid token reads, and a write needs `write` ([validated by answers 401 to a plan read without a bearer token @17bf5d7d](../apps/lore-api/src/integration-tests/plan-routes.test.ts#L126), [validated by answers 403 to a plan created with a read-only token @7628af00](../apps/lore-api/src/integration-tests/plan-routes.test.ts#L133)).
- A browser opens the socket with an opaque collab token. lore-api mints it at the web tier's request, after the web tier has checked the person's session and repo access. Only its sha256 is stored, bound to one plan of one repo, and it expires after ten minutes. No signing secret is shared between web-ui and lore-api ([validated by @651b7a2a](../apps/lore-api/src/integration-tests/plan-collab-tokens.test.ts#L45), [validated by @ed43938c](../apps/lore-api/src/integration-tests/plan-collab-tokens.test.ts#L81)).

## Consequences

- **lore-api runs one replica while plans are live in it.** Hocuspocus keeps each open document in the memory of the process whose socket it arrived on. Two people routed to different replicas would each edit their own copy until the next store. A second replica needs sticky routing by document name, or a shared Hocuspocus backplane, first.
- The lore-api ingress holds idle connections for an hour (`proxy-read-timeout`), because a plan page keeps its socket open while someone reads.
- A rollout waits up to 45 s (`terminationGracePeriodSeconds`), so planning-sync's `onPreStop` can store debounced keystrokes before the pod goes.
- Lore installs the packages as git dependencies on built-artifact tags (`<package>-dist-v<version>`, made by planning-station's `dist-tags` workflow). planning-station is a public repository, so CI and image builds need no credentials to fetch them.
- A new planning-station release reaches lore by bumping the tag in `package.json`. npm records the dependency as `git+ssh://` in the lockfile either way; a public repo installs anyway through GitHub's tarball endpoint.
- _(Amended 2026-09-23, [ADR-048](ADR-048-one-websocket-for-live-channels.md).)_ The browser no longer opens `/api/plans/collab` itself: the plan's collaboration protocol rides a `plan` channel of the tab's one live socket at `/api/ws`, tunnelled by lore-api to the same Hocuspocus instance. The library's mount stays on the listener, the collab token ceremony is unchanged, and `LORE_PLANS_WS_URL` is replaced by `LORE_WS_URL`.

## Amendment (2026-09-22): the agent edits the plan as a file, moved by reference

- **The pod edits `plan.md`**: lore-api renders the live plan as Markdown and turns an edited file back into ops for only what changed ([validated by @1a20ff13](../apps/lore-api/src/work/plans/plan-file.test.ts#L76), [validated by writes a draft's plan.md into Ana's live plan as the planning agent's edits @051b6bed](../apps/lore-api/src/integration-tests/plan-routes.test.ts#L458)).
- **A Refine's context lives on the run**, not in the agent's answer: lore-api records slot, hash and uses when the Refine is asked for, and when the file comes back writes the sections the agent added straight in and proposes its edits to existing sections, each under the section it touches (planning-station 0.6.0, 2026-09-24) ([validated by @8e531896](../apps/lore-api/src/work/plans/plan-file.test.ts#L245)).
- **The agent gathers before it writes**, through the Lore MCP gateway its pod already has: `lore_assemble_context`, the `lore_query_graph` knowledge graph, and `query_trace` ([validated by @c8a3fcb8](../libs/shared/src/outbound/project/agents/agent-defaults-content.test.ts#L345)).

### Rationale

The planning agent answered in a `result.json` of agent ops, and kept getting that grammar wrong. A stale prompt had it answer in the old wizard's shape, and every draft was dropped. The ops could not add a question or a section either. The plan rode the prompt as JSON, and a plan outgrows every inline channel: an env var or argv string (128 KiB), the Agent object (~1.5 MB), and the event stream (128 KiB inline, 1 MB per sink request). The file transport is ai-agent-subsystem's `spec.files` and `output.watch[].upload`.

Sections are open, and only the agent changes them: a plan may carry `custom-<id>` sections the template lacks, added and retitled by the agent's ops, while people write inside sections but never add, rename or remove one. planning-station holds and tests that rule (`specs/planning-document`, `specs/planning-editor`).

## Amendment (2026-09-23): a plan after approval

- **lore-api owns the lifecycle, not the library's bare routes.** Its `approve` route decides against the planning line BEFORE calling the library: a line parked on its author is handed over; no open line starts a fresh `feature-planning` line entered at `analyse-specs` (the engine's new `entry_node` arg, the run's clone entering where its args say); a line the agent is on is refused with the reason. `reopen` reports `changes_requested` to the parked spec-PR node and turns the plan back into a draft; `spec-work` is the same fresh pass as a retry. The web tier calls these, never `/api/plans/{id}/approve` directly ([validated by hands the plan over when its line waits on the author @4e977d62](../libs/shared/src/outbound/project/plans/planning-line.test.ts#L29), [validated by answers 409 to approving Ana's plan while its sections are still empty, naming what it lacks @fe7e43cc](../apps/lore-api/src/integration-tests/plan-routes.test.ts#L303), [validated by starts a fresh spec pass on the floor for Ana's approved plan whose line is not running @848068d5](../apps/lore-api/src/integration-tests/plan-routes.test.ts#L319), [validated by reopens Ana's approved plan as a draft, and refuses to reopen it twice @6c43af72](../apps/lore-api/src/integration-tests/plan-routes.test.ts#L333), [validated by @2837e2a9](../apps/web-ui/src/lib/api/plans.test.ts#L85)).
- **The page reads one state.** `planPageState` folds the plan's status and its run into one of ten states; the editor's read-only flag, the outline's actions (approve, reopen, retry, the spec PR link) and the run line all read it. Regenerate is never offered on an approved plan ([validated by is spec-work-failed after a run that failed or ended short of completing, and with no run at all @6a40d1b4](../apps/web-ui/src/lib/plan-page-state.test.ts#L153), [validated by is delivered once the run completed @eec49a97](../apps/web-ui/src/lib/plan-page-state.test.ts#L164), [validated by links spec PR #7 by its title under 'Spec waiting for review', in a new tab, and offers Reopen plan while the PR is open @b7baf104](../apps/web-ui/src/app/repos/[owner]/[repo]/plans/[id]/PlanOutlineActions.test.tsx#L123), [validated by offers Retry the spec work and Reopen plan after the spec work failed @35569da6](../apps/web-ui/src/app/repos/[owner]/[repo]/plans/[id]/PlanOutlineActions.test.tsx#L213), [validated by leaves the failed spec work to the warning and offers no Regenerate plan @9ffc85e0](../apps/web-ui/src/app/repos/[owner]/[repo]/plans/[id]/PlanToolbar.test.tsx#L162)).
- **A revision after merge is a new spec PR.** Re-approving a plan whose specs merged starts a spec pass briefed as an amendment of what is on main, on a new branch; decomposition runs again for it. The approve route amends the brief itself, so a re-approval revises those specs whether it starts the pass or hands the plan to a line still waiting on its author — the Retry button is not the only way in ([validated by @2d6f4f11](../libs/shared/src/outbound/project/plans/plan-briefs.test.ts#L138), [validated by briefs the fresh pass as an amendment to the specs on main when the plan was reopened after spec PR #7 merged @d7874549](../libs/shared/src/outbound/project/plans/floor-plan-line.test.ts#L647), [validated by hands the author visit the amendment brief while spec PR #9 is still open on the branch @4058a45a](../libs/shared/src/outbound/project/plans/floor-plan-line.test.ts#L663)).

### Rationale

Approval used to be the end of what the page knew: the status flipped, the editor stayed open (lore-api's socket silently refused the edits), the outline kept saying "Ready for approval", and a failed spec pass offered to redraft the plan. Nothing could send an open spec PR back to the plan's people, though the line had the `merged → author` edge for it. The alternative to a fresh line for a revision — forking the merged line onto its delivered branch — would push onto a branch GitHub may already have deleted and inherit the old PR number, so the fork was not used. planning-station's editor learned to say who approved the plan in its outline and to delete a comment behind a confirmation (planning-editor 0.6.0).

## Amendment (2026-09-25): the agent is a collaborator on the plan, not a file writer

- **The planning agent edits the Yjs document it shares with people.** It holds one direct connection to the plan with an awareness state of its own, so people see it present while its pass runs, and it changes the plan one op at a time through the gateway's `lore_plan_edit`, each op guarded by the hash of the block it read; a block a person changed since is refused, and the agent reads it again ([validated by edits the live plan through lore_plan_read and lore_plan_edit instead of uploading a file @9d38ae1d](../libs/shared/src/outbound/project/agents/agent-defaults-content.test.ts#L435), [validated by tells the agent to reread and retry when block p-1 changed under it @70c35976](../apps/mcp-server/src/transport/tools/plan/plan-edit.test.ts#L97)).
- Decision: the upload path of the 2026-09-22 amendment went with Lore's own Floor on 2026-10-02; no shipped recipe used it, and the planning line on the external floor edits the plan through `lore_plan_edit`

### Rationale

A pass that wrote a whole file and handed it back replaced the plan at the end, so people watched a placeholder and their edits during the pass raced the upload. Editing op by op on the shared document lets people watch the draft appear and write beside it, and the per-block hash keeps the agent from overwriting their words.

## Amendment (2026-12-19): one assembly line per plan button

This supersedes the 2026-09-23 amendment's "a line parked on its author is handed over": no planning line waits on its people any more.

- **Each button runs a line of its own, which ends when its work is done.** Create and Regenerate run `plan-create`, a Refine and Refine all run `plan-refine`, Validate runs `plan-validate`, Generate prototype runs `plan-prototype`, and Approve runs `plan-approve`, which writes the spec, opens its PR, waits on its merge and hands the plan back through a `plan-handback` station when the spec work cannot go on ([specs/7-feature-planning](../specs/7-feature-planning/spec.md) FR-27, FR-28).
- **A plan has one planning run open at a time.** All five lines take `plan_id` as their subject, and the floor holds one open run per repository and subject, so a button pressed while one is open is refused. Between runs the plan waits on its people on its own page, not on a station.
- **The lines are Lore's floor pipeline files**, published to the organisation pack `re-cinq/lore-assembly-lines` with every other line Lore ships, so a pack may replace each one. A version of a planning line, the organisation pack's or a repository's, that leaves out a step Lore starts at or reads by name (`ANSWERED_STATIONS`) is refused, and the floor keeps the version it holds.

### Rationale

One run per plan kept every button inside one 25-step line, so a pack that wanted a different validation had to copy the whole line and lose every later change to drafting and spec writing. A line per button lets a pack replace one of them. The floor resumes the agent's conversation by repository, step name and `plan_id` whatever the line, so a Refine on its own line still continues the conversation the first draft began. A run that ends also leaves nothing parked for a person who walked away: the plan holds the content, and the next button starts a fresh run.

## Background: retired with Lore's own Floor (2026-10-02)

These statements described Lore's own cluster agent, deleted on 2026-10-02; they are kept as the record of what it did.

- A cluster with no files endpoint never claims a planning pass: a pod that downloads a file requires the `agent-files` tag, which a cluster-agent offers exactly when it has `LORE_AGENT_FILES_URL`.

- **The file moves by reference, never inline.** The Floor hands each planning pod a reference, `runs/<run>/plan`, and the executing cluster-agent resolves it against its own `LORE_AGENT_FILES_URL`. The init downloads the file before the agent starts, the supervisor uploads it on exit, and the Floor carries both directions at `/api/agent-files`.
