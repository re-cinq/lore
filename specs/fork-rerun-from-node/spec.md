# Feature Specification: Fork-and-Rerun of Assembly Lines from a Completed Node

| Field   | Value                                   |
|---------|-----------------------------------------|
| Feature | Fork-and-Rerun of Assembly Lines from a Completed Node |
| Branch  | `feat/fork-rerun-from-node`             |
| Status  | Retired                                 |
| Created | 2026-08-07                              |
| Owner   | Platform Engineering                    |

Fork-and-rerun turns a terminal assembly-line execution into a new one that inherits its green prefix: `start` gains a `resumeFrom: { lineId, nodeId }` variant that copies the source line's node rows through the chosen node under a fresh line id, so the ordinary event-driven walk picks up at the next node instead of re-paying for everything that already succeeded. This specification supersedes ADR-041, which is removed in the same branch.

> **Retired 2026-10-02.** The engine that walked these runs (`apps/floor`) is deleted, so a fork queued in Postgres had nothing to walk it. The route (`POST /api/assembly-runs` with `resume_from`), the hand-run route (`POST /api/assembly-runs/{id}/run-station`) and the run page's two buttons are removed (`specs/external-floor` FR7.13). A run is retried on the external floor. The port code under `libs/shared/src/outbound/project/assembly-runs/` that implemented the fork is unreachable and goes with the rest of the old run store (#2428). What follows is the record of how it worked.

## Problem Statement

When a line fails at node 5 of 6, the remedies today are retry-the-task —
re-running the whole line and re-paying for the green prefix — or manual
surgery on `pipeline.station_runs`. On a long implementation line
that is tens of minutes and real API spend per debugging cycle, and the
cost scales with exactly the lines where debugging matters most.

The walk's state, however, is already replay-derived. `nextTransition()`
(`libs/assembly-lines/src/transition.ts`) computes the next step purely
from the persisted node rows plus the definition graph; the Floor's
`advanceLine` is only its IO driver. The design consequence, so far
unexploited, is that "resume from node N" is **data manipulation, not
execution-engine work**: copy rows 1..N under a fresh line id, insert the
ordinary `assembly_run.start` event, and the existing walk continues from
where the copy stops. No new executor, no new state machine, no change to
`nextTransition` at all.

Peer systems treat resumability at sub-run granularity as table stakes for
long agent runs — LangGraph ships it as time travel over checkpoints,
Attractor checkpoints after every node — and both reach for it primarily as
a debugging affordance rather than a fault-tolerance one.

## FR1 — The `resumeFrom` start variant

- `AssemblyLinesPort.start` accepts an optional `resumeFrom: { lineId, nodeId }`, mints a fresh per-attempt assembly-line id exactly as a plain start does, and returns it. ([validated by `assembly-lines.test.ts@8e70c1c1`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1186))
- A `resumeFrom` start leaves the source line's own row and node rows untouched — the fork is a new attempt, never an edit of the recorded one. ([validated by `assembly-lines.test.ts@ed19bdb4`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1271))
- `branch` is inherited from the source line, and passing `branch` alongside `resumeFrom` is a validation error rather than a silent override. ([validated by `resume.test.ts@9129b9ad`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L182), [`assembly-lines.test.ts@b8909003`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1490))
- `taskId` is inherited from the source line, and passing `taskId` alongside `resumeFrom` is a validation error on the same grounds. ([validated by `resume.test.ts@10371289`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L192), [`assembly-lines.test.ts@b8909003`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1490))
- `args` are inherited from the source line when omitted and replaced wholesale when supplied, so an operator can inject corrected inputs for the replayed remainder; a legacy source row whose `args` column is NULL forks with `{}`, exactly as a plain start would store. ([validated by `assembly-lines.test.ts@89eb89aa`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1290), [`assembly-lines.test.ts@2a8ff5c1`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1516), [`assembly-lines.test.ts@a921a133`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1567))
- A `resumeFrom` start whose `repo` differs from the source line's is rejected: a fork inherits the source's branch, and a branch means nothing in another repository. ([validated by `resume.test.ts@6c7bed7a`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L218))
- A `resumeFrom` start whose `definitionName` differs from the source line's is rejected — replaying one definition's node rows against another definition's graph is not a fork. ([validated by `resume.test.ts@29d193a4`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L228))
- The repo-scoped `AssemblyLines` facade passes `resumeFrom` through unchanged, so callers write `project.assemblyLines.start(name, { resumeFrom, definitionHash })`. ([validated by `assembly-lines.test.ts@1735c59a`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1594))

## FR2 — Copy semantics

- The copy runs through the chosen node's **latest completed row inclusive**, so earlier iterations of that node — everything a back-edge produced before it — ride along in visit order. ([validated by `resume.test.ts@716b63ed`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L89), [`resume.test.ts@f3a61ea2`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L94), [`resume.test.ts@17be5560`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L98), [`resume.test.ts@56826ff2`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L104), [`resume.test.ts@1827cb22`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L131), [`resume.test.ts@ef3317f9`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L158), [`assembly-lines.test.ts@a77ed272`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1209), [`assembly-lines.test.ts@c3531652`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1474))
- Copied rows carry the source row's `outcome`, `commit_sha`, `started_at` and `finished_at` — the inherited prefix keeps the provenance of the run that actually produced it rather than masquerading as fresh work — but never its `agent_cr_name`, which is nulled on copy: the run-viz and cost correlation joins resolve a CR name to the newest matching node row, and an echoed name would steal the source's late-arriving agent-event and cost rows. ([validated by `resume.test.ts@ce17153b`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L141), [`assembly-lines.test.ts@a77ed272`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1209), [`assembly-lines.test.ts@be1a6c6d`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1532))
- A `resumeFrom` naming a node the source line never completed — never visited, or visited and still open — is rejected, because there is no replayable prefix to copy. ([validated by `resume.test.ts@1eaa9561`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L307))
- *(amended 2026-09-02)* `resumeFrom` MAY name an `iteration`, and the copy then runs through exactly that completed visit instead of the node's latest row. This is what makes a LOOP retry expressible: on a line with back-edges, the node before the retry target can have run again later — or BE the target, on a self-edge, where cutting at the latest row would copy the failed visit itself and the fork's replay would re-derive the spent `iteration_max` as a fork dead on arrival. A named iteration the source never completed, or one still open, is rejected on the same no-replayable-prefix grounds. ([validated by names the exact visit when an iteration is given, not the latest @48379350](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L113), [`resume.test.ts@53984780`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L119), [`resume.test.ts@8f0df217`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L123), [`resume.test.ts@3b597bc5`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L273), [`resume.test.ts@c94dd21f`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L291), [`assembly-runs.test.ts@d025fcab`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1253))
- A prefix containing an unfinished row before the cutoff is rejected: an outcome-less row replays as `await`, so copying it would mint a line that can never advance. ([validated by `resume.test.ts@0d0fdcfb`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L321))
- The Postgres adapter writes the line row, the `assembly_run.start` event and every copied node row in ONE data-modifying CTE, exactly as a plain start writes its two, so a fork is never half-created. ([validated by `assembly-lines.test.ts@f6bc20bd`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1458), [`assembly-lines.test.ts@c3531652`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1474), [`assembly-lines.test.ts@be1a6c6d`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1532))
- Validation completes before anything is written; the properties it reads — a terminal line's status, definition name, repo and stamped hash — are immutable once observed, so the read-then-write split introduces no window in which a validated fork becomes invalid. ([validated by `assembly-lines.test.ts@361fb011`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1343), [`assembly-lines.test.ts@ec217e04`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1443), [`assembly-lines.test.ts@d6c885ad`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1546), [`assembly-lines.test.ts@00538c92`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1555))
- The plain (non-fork) start path is unchanged: same statement, same parameters, no copied-rows CTE, and the double agrees with the adapter on it exactly — both state an explicit null parentage in the `assembly_run.start` event, and neither stores a caller-supplied `definitionHash`, which is a resume input the Floor re-stamps. ([validated by `assembly-lines.test.ts@00538c92`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1555), [`assembly-lines.test.ts@76c70927`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1625), [`assembly-lines.test.ts@66005ec7`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1639))

## FR3 — Only terminal lines fork

- A `resumeFrom` whose source line is still `queued` or `running` is refused, naming the status. ([validated by `resume.test.ts@98139279`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L242), [`assembly-lines.test.ts@06dcee1f`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1363), [`assembly-lines.test.ts@d6c885ad`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1546))
- A `resumeFrom` whose source line does not exist is refused. ([validated by `resume.test.ts@12d2390b`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L212))
- Decision: the terminal-source rule is the overlap guard's lesson, not squeamishness — the fork reuses the source's branch, so a live source would put two lines on one working branch and let them race for the same commits.

## FR4 — Definition-drift guard

- Decision: `pipeline.assembly_runs` carries the `blueprint_hash`, `resumed_from_run_id` and `resumed_from_node_id` columns (added by the idempotent migration `0036_assembly_line_fork_columns.sql` under their pre-rename names, renamed by 0040) with a partial index on the parentage pointer — schema evidence, not a unit-test target. No FK on `resumed_from_run_id`: losing a source row must never cascade into the fork that outlived it.
- The hash covers the definition's behaviour, not its prose: two loads of the same definition hash equal regardless of key ordering, a reworded `description` is ignored at every depth, and any change to a node or an edge changes it. Node and edge ORDER participates deliberately — `selectEdge` falls back to the first matching candidate, so reordering two `always` edges out of one node can change the walk. The prose exclusion is a denylist, not an allowlist of semantic fields, so a field added to the loader schema later is hashed by default and the guard over-refuses rather than forking across a change it never learned about.
- The stamp records the hash only when the row carries none, in the Postgres adapter and the in-memory double alike, so a redelivered start that loads a since-edited definition cannot re-point a run at a graph it never ran. *(Amended 2026-08-14: the same call now stores the cloned graph beside the hash — see FR6.38 in `specs/6-dark-factory/spec.md`. The write-once rule is unchanged and covers both, for exactly this reason; the guard's left-hand side becomes the run's OWN stored graph rather than a hash of a file that may no longer exist.)* ([validated by `assembly-lines.test.ts@91883261`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1109), [`assembly-lines.test.ts@78d3625e`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1119), [`assembly-lines.test.ts@611c5945`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1128), [`assembly-lines.test.ts@9c8b2174`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1138))
- A `resumeFrom` start requires the caller to supply the current definition's hash, and rejects a mismatch against the source line's stored hash rather than replaying node rows against a graph that has since changed. ([validated by `resume.test.ts@f18ade58`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L202), [`resume.test.ts@2a842ba1`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L265), [`assembly-lines.test.ts@00538c92`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1555))
- A source line whose stored hash is NULL — every row predating the column — is rejected with a message naming the backfill, an honest limitation preferable to forking across silent definition drift. ([validated by `resume.test.ts@4a55ea90`](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L255))

## FR5 — Audit trail and walk integration

- The `assembly_run.start` event params carry the fork parentage, so the audit record of *why* a line exists rides with the trigger. ([validated by `assembly-lines.test.ts@a7a975d3`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1307), [`assembly-lines.test.ts@9e610570`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1331), [`assembly-lines.test.ts@f6bc20bd`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1458))
- The line row itself records `resumed_from_run_id` and `resumed_from_node_id`, because `pipeline.events` rows are pruned once handled and an event alone is not a durable audit substrate. ([validated by `assembly-lines.test.ts@8e70c1c1`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1186), [`assembly-lines.test.ts@9e610570`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1331), [`assembly-lines.test.ts@b8909003`](libs/shared/src/outbound/project/assembly-runs/assembly-runs.test.ts#L1490))
- *(retired 2026-08-19 — the branch-overlap guard was replaced by the subject key, specs/6-dark-factory FR6.49)* A fork used to defer as `lease_held` when it landed on a branch another open line already held, which required the guard to measure against the inherited prefix rather than an empty node list. A fork now INHERITS its source's `subject_key`, so it holds exactly the guard its source held and a second run for that subject cannot be started at all. Safe because forking is legal only from a terminal run, so the key is always free. ([validated by a fork takes over the subject of the run it forks from @b40fde2e](libs/shared/src/outbound/project/assembly-runs/assembly-runs.contract.test.ts#L800))
- *(retired 2026-08-19 — same replacement)* The guard read the prefix count fixed at fork time rather than one recomputed from current rows, because a fork whose walk revisits the node it resumed from (`implementation.yaml` loops `validate` back to `implement`) would otherwise re-arm the guard mid-walk and close a RUNNING fork as `lease_held`. The failure mode is now structurally impossible rather than guarded against: the subject guard is enforced by a unique index when a run is STARTED, so nothing re-evaluates it while a walk is in progress. ([validated by a fork takes over the subject of the run it forks from @b40fde2e](libs/shared/src/outbound/project/assembly-runs/assembly-runs.contract.test.ts#L800))

## Alternatives rejected

- **Whole-line retry only.** The status quo. The cost of re-running the
  green prefix scales with exactly the lines — long, expensive,
  many-noded — where iterative debugging is most valuable.
- **Mutating the failed line in place.** Violates the per-attempt identity
  that migration 0025 deliberately established (a uuid per execution, not
  per task) and destroys the audit history of what the failed attempt did.
- **Editing node state on fork (LangGraph-style state surgery).** Powerful,
  and explicitly out of scope: hand-modified runs feeding auto-merge is an
  unauditable path to a merged commit. `args` replacement is the bounded
  version of the same affordance.
- **Hashing the raw YAML bytes.** Rejected in favour of hashing the parsed
  definition: a comment or reflow would otherwise read as drift and block
  every fork of every prior run.
- **Deriving the current hash inside the port.** `libs/shared` cannot import
  `libs/assembly-lines` (the dependency runs the other way), so the caller
  supplies the hash it loaded. This also keeps the port free of YAML IO.

## Consequences

- The change is concentrated in the start API plus one Floor stamping call;
  `nextTransition` and the walk are untouched, which is the point of the
  replay design.
- Failed-line diagnosis stops costing a full rerun. An operator can bisect
  a flaky node by forking repeatedly from the node before it.
- Copied rows do *not* reference the source attempt's Agent CR names:
  `agent_cr_name` is nulled on copy. Run-viz ingest and cost attribution
  both correlate by CR name with the newest node row winning, so an echoed
  name would re-point any late-arriving agent-event or cost row from the
  source to the fork — and the window is not theoretical, because the
  event sink is fire-and-forget with retries and the canonical fork
  subject is a *failed* line, whose ingest is the most likely to be
  lagging. The price is that inherited rows carry no pod-log link on the
  fork's run page; the source line, one `resumed_from_run_id` hop away,
  keeps the full history. Safe for the walk and the reaper: every
  inherited row is proven terminal by `resolveResumePrefix`, and only
  open rows are ever read back by CR name.
- A copied row is identifiable to consumers without a per-row flag: a
  fork's inherited rows are exactly its first `inherited_node_count` node
  rows in id order.
- Rows predating the `blueprint_hash` column cannot be forked until
  backfilled. No backfill ships here; the rejection message names the
  column so the operator knows what to fill.

## FR6 — The run-page retry affordance *(added 2026-09-02)*

The fork stopped being programmatic-only: the run page's node inspector offers
"Retry from this node" on a terminal run, and the click travels
web-ui → lore-api `POST /api/assembly-runs` → the FR1 `resumeFrom` start.

The retried node is never named on the wire — the button names the fork SOURCE (the
kept prefix's last visit) and the walk replays the retried node as its
successor, so the HTTP surface adds no second routing rule.

- `POST /api/assembly-runs` accepts an optional `resume_from: { run_id, node_id, iteration? }` and forwards it to `start` as the FR1 `resumeFrom` input, on the same wire-naming grounds as `definition`; a zero or negative iteration is a schema 400, because visits count from 1.
- `branch` alongside `resume_from` is rejected at the route edge — the FR1 port refuses it too, but a schema 400 names the field instead of surfacing a thrown error as a 500.
- *(amended 2026-09-02)* The route fills `blueprintHash` from the CURRENT definition on a `resume_from` start — the drift guard's left-hand side loads where the definitions live, since `libs/shared` cannot derive it. Without this, every HTTP fork died as an opaque 500 ("resume-from start requires definitionHash") while the route's own tests, which stub `start`, stayed green. A `resume_from` naming a definition the loader does not know is a 400.
- *(amended 2026-09-02)* A fork the port REFUSES — definition drift, a non-terminal source, a visit the source never completed — comes back as a 409 carrying the refusal's own message, because the port validates before writing anything and the person clicking retry needs the reason, not "Internal Server Error". The refusals are their own type (`ResumeRefusedError`), so the mapping discriminates by TYPE, never by message prose: anything else the start throws — a dropped DB connection — surfaces as the 500 it is, because an outage dressed as "the fork was refused" sends the operator chasing definition drift. The web-ui proxy hands the refusal to the button verbatim (4xx pass through; only a reasonless upstream answer degrades to a 502), and the button renders it inline. ([throws ResumeRefusedError for every refusal @7c84f1d8](libs/shared/src/outbound/project/assembly-runs/resume.test.ts#L166))
- *(amended 2026-09-10)* A fork is also refused while another open run already holds the subject key it would take over, and the refusal names that run. The source being over frees its key only from the source: the backlog loop's repo-wide `backlog` key is shared by every ticket, so retrying one ticket's run while another ticket's is in flight used to trip the `(repo, subject_key)` in-flight index and surface as a bare 500 (a 502 at the button). Both adapters check before writing, and the Pg one maps a unique violation from a start that won the race in between to the same refusal. A fork that names its own subject key is a fork all the same: it is refused, never joined onto the run already working that subject. ([validated by a fork is refused, naming the run in flight, while another run holds the subject it would take over @a63ec079](libs/shared/src/outbound/project/assembly-runs/assembly-runs.contract.test.ts#L837), [a fork naming its own subject is refused, not joined, while another run holds that subject @161207db](libs/shared/src/outbound/project/assembly-runs/assembly-runs.contract.test.ts#L915))
- The retry target maps to its fork source purely from the visit rows: the visit immediately before the target's latest row, named by `(node_id, iteration)`. *(amended 2026-09-02)* Naming the ITERATION is what keeps the mapping exact on looping lines — the predecessor node may have run again after the retry target (a `validate → implement` back-edge), and on a self-edge the predecessor row belongs to the retried node itself, whose earlier iteration is the cut. The original node-only form refused both shapes; loops are exactly where retries matter most, so the refusal was the defect.
- No retry is offered where no exact fork exists: the entry node (no prefix to keep), an unvisited node, or a prefix holding a still-open visit.
- The inspector offers the retry in the node CARD'S HEADER row — beside the outcome pill, where the failure it answers is announced — only on a terminal run with a resolvable fork source, and posts the run id plus the SOURCE visit's node id and iteration as the request body.
- Decision: an `iteration_max` already exhausted at the failure point does not block the retry. The failed visit itself is never copied, so the fork's replay derives exactly one fresh attempt of the retried node; a repeat failure re-derives the same exhaustion and the fork fails the way its source did — honest, and exactly what a bisecting operator wants to observe.
- *(amended 2026-09-02)* The click is a fetch from the page, never a document navigation: the proxy answers JSON (`{ id }` on success), the button navigates to the new run itself, and a failure — the proxy's error or the network's — renders inline beside the button with the control re-enabled, instead of stranding the person on a bare JSON error screen at the API's URL, which is what the original native form POST did with every non-2xx answer.

### Rationale — the proxy's trust boundary

The web-ui proxy (`/api/assembly-runs/rerun`) reads the source run from
lore-api to learn its repo and blueprint — the browser is trusted with ids,
never with authz facts — authorizes the user against that repo, starts the
fork, and redirects to the new run's page. It is coverage-exempt IO glue
(`src/app/api/**`), same as the review-trigger proxy it mirrors.

## FR7 — The retried node hears its own failure history *(added 2026-09-02)*

### Rationale — why the fork needs it

A retry that is handed a byte-identical prompt repeats itself — the
implementation loop already learned this once and grew the incoming-failure
block (`specs/implementation-loop`). The fork re-opens the same hole one level
up: the copy NULLS `failure_class`/`failure_detail` on inherited rows (FR2 —
a copied verdict would kill the replay), and the failed visit is not copied at
all, so a forked run's own rows cannot say why its retried node failed. The
details live only on the source run's rows, one `resumed_from_run_id` hop away.

### Requirements

## FR8 — Run any station, at any time *(added 2026-09-23, amended 2026-09-24)*

- `POST /api/assembly-runs/{id}/run-station` with `{ node_id, actor }` asks for the named station's NEXT ITERATION IN THE SAME RUN, and answers 202 with that run's own id. The ask travels to the Floor as an `assembly_run.run_station` event naming the run, the node and the person, since only the Floor resolves a dispatch. A node the run's graph does not have is a 400; a run that does not exist a 404 ([validated by @e62a2f6e](libs/shared/src/outbound/project/assembly-runs/run-events.test.ts#L17)).
- A run that already ENDED is reopened before the ask is sent — `running` again, with no outcome, reason or finish time — so its page goes live at once, and its settled task goes back to running. Reopening takes the run's subject back, so when some OTHER open run took that subject since, the ask is refused with a 409 naming it ([validated by @ff79d9bc](libs/shared/src/outbound/project/assembly-runs/assembly-runs.contract.test.ts#L986), [validated by @169633a3](libs/shared/src/outbound/project/assembly-runs/assembly-runs.contract.test.ts#L1002)).
- While a MACHINE station of the run is still working, the ask is refused with a 409 naming it: two pods would work one branch at once. A wait on a person is what running a station moves past, so a visit parked on a human station is closed `cancelled`, naming who ran what, and the station launches. The dispatch is resolved BEFORE the wait is cancelled, so a launch that cannot be built — an unknown recipe, say — leaves the run parked exactly as it was instead of cancelling the wait and failing the line for an outcome no edge routes (plan b4b2026f, 2026-09-24).
- The Floor launches the node at one past its highest recorded iteration, and the visit records the person in `station_runs.requested_by` (migration 0092) ([validated by @2e3ca6c8](libs/shared/src/outbound/project/assembly-runs/assembly-runs.contract.test.ts#L970)).
- The walk replay RESTARTS at the newest visit a person ran by hand: the visits before it still number later iterations, so no revisit collides with a recorded row, but they route nothing and their spent retry budgets are not carried — a person acting grants a fresh budget, as a human-gated back-edge does. The run's closing outcome reads only the visits from that restart on.
- The web-ui proxies the click the way the retry proxy does: it resolves the run's repo server-side, authorizes the person against it, sends their login as the actor, and passes a refusal through with its reason.
- The node inspector offers **Run this station** on every node, visited or not, live or ended, beside the retry where one exists. It asks first — a live run's popup says a wait on a person is closed, an ended run's that the run reopens — posts only on confirm, reloads the same run page, and shows a refusal inline with the control re-enabled.

- A plan's **Rework the specs from the review** runs the planning line's `write` station by hand through this same path (specs/7-feature-planning): lore-api gathers the spec PR's review into the run's args first, then asks for the station, so the parked PR wait is cancelled and the writer's next iteration runs in the run that holds its earlier ones.
- *(Superseded by `specs/7-feature-planning` FR-27.)* **Validate the plan** used to run the `feature-planning` line's `validate` station by hand while the line was parked on `author`; it now starts its own `plan-validate` run at its `validate` entry node (specs/7-feature-planning FR-19, FR-27). ([validated by calls validate right away when Validate the plan is clicked @480f2f78](../../apps/web-ui/src/app/repos/[owner]/[repo]/plans/[id]/PlanOutlineActions.test.tsx#L239), [validated by asks lore-api to validate plan p1 in gedaiu's name @e55a535e](../../apps/web-ui/src/app/repos/[owner]/[repo]/plans/[id]/actions.test.ts#L538), [validated by validates nothing for someone GitHub does not let see the repo @e3f9718e](../../apps/web-ui/src/app/repos/[owner]/[repo]/plans/[id]/actions.test.ts#L554), [validated by answers 202 with a new plan-validate run when validating a draft plan no planning run has touched @0a983672](../../apps/lore-api/src/integration-tests/plan-validate.acceptance.test.ts#L161), [validated by starts plan-validate for the draft plan, carrying no markdown since the validator reads the plan live @4f9084fd](../../libs/shared/src/outbound/project/plans/floor-plan-line.test.ts#L989), [validated by walks plan-create, plan-refine, plan-validate, plan-prototype and plan-approve from their own entry to done or failed, each taking plan_id as its subject @28bbb9a0](../../libs/assembly-lines/src/floor-pipelines/floor-pipelines.test.ts#L1837), [validated by routes plan-create analyze to plan-grounding then done, plan-refine analyze through plan-pass-end and plan-grounding to done, plan-validate validate to plan-findings then done, and plan-prototype sketch to sketch-pass-end then done, with no step that waits on a person @469bb743](../../libs/assembly-lines/src/floor-pipelines/floor-pipelines.test.ts#L1916), [validated by adds each reported finding and removes the unresolved ones the pass no longer reports, keeping resolved ones @cc340252](../../apps/stations/src/planning/plan-findings/station.test.ts#L76))

### Rationale — why the same run, not a fresh one

The retry (FR6) only offers a node with an exact fork source on a terminal
run. A person watching a line parked on a human station, or one that failed
at a node they want to run again, could not make any station run: the plan
page's author saw "changes requested" on the run page and had no way to force
the spec work on. Every node of the inspector now offers **Run this station**,
on any run, in any state.

The first cut (2026-09-23) started a FRESH run entered at the node
(`entry_node`) and cancelled the source. That split one piece of work across
two runs: the new run's graph began at the clicked node, so its page drew a
different, shorter line, and the earlier attempts of that very node stayed
behind on a run nobody was looking at any more. A station run again is
another iteration of that station, so it belongs beside its earlier
iterations, in the run that already holds them.

## Out of Scope
- Editing inherited node state (outcomes, commit shas) on fork.
- Backfilling `blueprint_hash` for historical rows.
- Forking a line whose definition is not a builtin assembly line (a
  single-CR run record has no graph to replay).

## Background: retired with Lore's own Floor (2026-10-02)

These statements described behaviour of `apps/floor`, the assembly-line engine Lore ran itself. It was deleted on 2026-10-02 (epic #2342, ADR-049): the external floor runs every line now, so the tests that validated these went with the code. They are kept as the record of what the old engine did.

- The Floor's `assembly_run.start` handler stamps the hash once, at the moment the definition resolves, and never overwrites an already-stamped value.

- The walk needs no change: the Floor's ordinary start handler marks the forked row running and `advanceLine` replays the inherited rows through `nextTransition`, which returns a launch for the successor of the cutoff node.

- *(added 2026-09-02)* A fork's start REOPENS the settled task it inherits. The source's terminal walk settled the task (`settleTaskForLine`, usually `failed`), and nothing wrote the resumption back: task-keyed surfaces (the implementation-loop page's "current" ticket) kept reporting the source's verdict while the fork ran, and a failed loop task stops guarding its issue — the backlog driver could pick the same ticket into a second task while the fork works the first. The start handler calls settle-task's start-side twin when the event carries a non-null `resumedFrom`: a `failed`/`cancelled`/`completed`/`needs-human-help` task flips back to `running` under CAS — a human retrying from the run page IS the help a parked task waited for — with the transition recorded and the source attempt's `failure_reason` cleared, so a running task never wears a stale failure; open states no-op (a duplicate delivery), and `merged` stays merged — that work shipped, and a fork over it is a deliberate rerun, not the task coming back.

- An agent node's dispatch prompt carries the node's OWN earlier failed attempts — every recorded failed visit of that node with a failure detail, oldest first; detail-less visits and non-failure outcomes (`success`, `changes_requested`) contribute nothing.

- The attempts render as their own prompt section, capped at the last 3 with each detail truncated at the same bound as the incoming-failure block; no failures, no section. It is appended IN ADDITION to the incoming-failure block — they answer different questions ("what just routed here" vs "what did I break on before") — and an attempt identical to the incoming failure is dropped rather than shown twice.

- On a forked run, the history is read through the `resumed_from_run_id` chain — each source run's rows keep their details, and a fork of a fork contributes each ancestor's attempts, oldest ancestor first, bounded at 5 hops. The fork's FIRST launch is precisely the retried node, so the source's failure reaches exactly the dispatch the retry exists for.

- A run that is no fork reads nothing beyond the visit rows the walk already holds — the source-run reads are gated on `resumed_from_run_id`, so the plain path pays zero extra queries.

- Running a HUMAN station parks the run on it, and the park is announced like any other (6-dark-factory FR6.40b), so its worker can act: running the planning line's `author` opens an approved plan for writing, where it used to leave the line parked on a read-only plan nobody could answer.
