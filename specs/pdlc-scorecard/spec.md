<!-- Based on github/spec-kit v1.0.12 (e77daa9) templates/spec-template.md,
     adapted to this repository's spec standard (.lore/spec-standard.md). -->

# Feature Specification: PDLC Scorecard

| Field   | Value                |
| ------- | -------------------- |
| Feature | PDLC Scorecard       |
| Branch  | pdlc-scorecard       |
| Status  | In Progress          |
| Created | 2026-12-21           |
| Owner   | Platform Engineering |

The PDLC Scorecard adds a read-only Scorecard page in Lore's side navigation beside Analytics and Spend that shows 30-day factory delivery gates, lead times, and change costs across the repositories the signed-in viewer can read, computed from existing Lore and floor records with drill-down links to the underlying items.

## Problem Statement

Leadership and investors judge an AI software factory on a short scorecard, and today those numbers live across Grafana panels, Prometheus series, and individual run pages that only an engineer can join up. Putting a single Scorecard page inside Lore brings those answers together for the last 30 days across the repositories the viewer can read, ahead of the customer demo on 22 December 2026 at 15:00 CET, with a small first version that shows live figures only where per-item records exist and leaves refinements as follow-up work.

## User Scenarios

### User Story 1 - View the 30-day scorecard across readable repositories (Priority: P1)

A signed-in viewer opens the Scorecard entry in Lore's side navigation beside Analytics and Spend and sees the 30-day factory gates, lead time, and cost per merged change across the repositories they can read, with live figures where per-item records exist, `not measured` tiles with explanations where records do not exist yet, and target values beside each metric.

**Why this priority**: Giving leadership and reviewers one readable page for the 30-day factory metrics is the core purpose of the feature ahead of the 22 December 2026 demo.

**Independent Test**: Sign in as a viewer with access to a set of repositories, open Scorecard from the side navigation, and confirm the 30-day tiles, item counts, targets, and `not measured` states appear.

**Acceptance Scenarios**:

1. **Given** a signed-in viewer, **When** they select Scorecard in the side navigation beside Analytics and Spend, **Then** the Scorecard page displays the 30-day metrics scoped to the repositories they can read, with Quality gate, lead time, and cost per merged change live and the unmeasured gates and tiles marked `not measured` with their reason and target.

### User Story 2 - Drill down from a live figure to its underlying records (Priority: P1)

A viewer wants to verify a live Scorecard number against the production record, so they follow the item-list link on a tile to inspect the runs behind it and navigate from each item to its run page, pull request, and CI checks.

**Why this priority**: Traceability from every live figure to the production record lets anyone audit the scorecard without joining Prometheus series and Grafana panels by hand.

**Independent Test**: Follow the `View runs` link from a live figure and verify each listed item links to its run page, pull request, and CI checks, and only includes readable repositories.

**Acceptance Scenarios**:

1. **Given** a live figure computed from items in readable repositories, **When** the viewer follows its `View runs` link, **Then** they see the list of runs behind the figure, and each item links to its run page, pull request, and CI checks.

### Edge Cases

- When fewer than the minimum threshold of items exist for a live figure, the tile displays `not enough runs` with the item count instead of a misleading percentage or summary value.
- Repositories the viewer cannot read are excluded from both computed figures and drill-down run lists. ([validated by scopes scorecard queries to the viewer's readable repositories via lowerRepos and excludes unreadable repositories from the response @a8ac5bd9](apps/lore-api/src/transport/routes/analytics/scorecard.acceptance.test.ts#L139))
- Gates and tiles without per-item records in the first version (`Plan gate`, `Spec gate`, `Security gate`, `Straight-through processing`, `Interventions per merged change`, `Context-eval answered rate`, `Idea to ticket queued`, and `Merge to deploy`) display `not measured` with the reason rather than failing or guessing.

## Requirements

### Functional Requirements

- **FR-001**: The feature adds a read-only Scorecard page (added at `apps/web-ui/src/app/scorecard/`, not yet on the default branch) linked from a Scorecard entry in the "Insights" side-navigation group (`apps/web-ui/src/components/shell/nav-groups.ts`) beside Analytics (`/analytics`) and Spend (`/spend`) with no new tab bar and with the Analytics and Spend pages unchanged, scoped to the last 30 days across the repositories the signed-in viewer can read (`readableReposOf` in `apps/lore-api/src/transport/http/repo-guard.ts`). ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#scope-p-2))
- **FR-002**: The Scorecard displays four gates using the first-time pass definition (passed on the first attempt with no send-back, fix round, or human intervention) and straight-through processing (the product of the four gate rates): Quality gate is live and counts merged loop tickets that passed first time under the definition in [`specs/factory-metrics/spec.md`](../factory-metrics/spec.md) (one run, no test-review send-back, no CI fix, no review fix, and no request for changes); Plan gate (plans approved without a validate finding left to fix and without being reopened), Spec gate (spec pull requests merged without the spec writer stopping for a person and without a request for changes), Security gate (merged loop pull requests whose dependency review and Lore code-review security findings were green on the first push, since no security scanner is chosen and only open review gaps are recorded at merge), and Straight-through processing (requiring all four gates) display `not measured` with the reason on each tile.
- **FR-003**: Below the gates, the Scorecard displays live median and P85 lead time from a ticket queued to its pull request merged and live average cost per merged change using the definitions in [`specs/factory-metrics/spec.md`](../factory-metrics/spec.md), marks idea-to-ticket-queued and merge-to-deploy as `not measured`, and marks human interventions per merged change (by kind: pull request closed unmerged, human commit on a loop branch, parked ticket answered, ticket edited after queued) and context-eval answered rate as `not measured` in the first version until per-item lists exist for them.
- **FR-004**: Each live figure shows the count of items it was computed from and displays `not enough runs` instead of a percentage or summary figure when the item count is below the minimum threshold of 5 items, and the page is not padded with other data. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#p_8585e0a5-c3b3-4bab-90e5-1593f8cda55e))
- **FR-005**: Every live figure links (`View runs`) to the list of runs behind it, and each listed item links to its run page (`apps/web-ui/src/app/assembly-runs/`), its pull request, and its CI checks, scoped to readable repositories so anyone can check the number against the production record.
- **FR-006**: Each metric displays its given target beside the figure without computing it: greater than 80% for the plan, spec, and security gates; greater than 70% for the quality gate; at least 40% for straight-through processing; and one week for idea to production.
- **FR-007**: The Scorecard computes its figures from existing Lore and floor records about runs, tickets, and pull requests (including floor run records via `/api/floor-runs` in `apps/lore-api/src/transport/routes/floor/floor-runs.ts`, served through a sibling analytics request registered in `apps/lore-api/src/transport/routes/analytics/analytics-routes.ts` that leaves `GET /api/analytics` in `apps/lore-api/src/transport/routes/analytics/analytics.ts` unchanged) and adds no new Prometheus series (`libs/shared/src/outbound/otel/metrics.ts`); the figures draw on what three places record: Lore (tickets, pull requests, reviews, plans, specs), the floor (runs, visits, human stations) and the context-eval results. ([validated by requires read scope, serves a 30-day response on GET /api/analytics/scorecard with an OpenAPI schema, and leaves GET /api/analytics unchanged @a8ac5bd9](apps/lore-api/src/transport/routes/analytics/scorecard.acceptance.test.ts#L48), [validated by performs only database reads and records no new metric series when serving GET /api/analytics/scorecard @a8ac5bd9](apps/lore-api/src/transport/routes/analytics/scorecard.acceptance.test.ts#L193), [validated by answers a server error, never a zeroed scorecard, when the scorecard query fails @de5fb8e6](apps/lore-api/src/transport/routes/analytics/scorecard.acceptance.test.ts#L277)) ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#ownership-p-1)) ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#constraints-p-2))

- **FR-008**: The Scorecard shows the four gates and straight-through processing, but only the Quality gate is live, with its first-time pass rate; the plan, spec and security gates and straight-through say `not measured`. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#scope-p-3))
- **FR-009**: Median and P85 lead time and average cost per merged change are shown live. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#scope-p-4))
- **FR-010**: Human interventions per merged change are shown by the four kinds the factory counts (pull request closed unmerged, human commit on a loop branch, parked ticket answered, ticket edited after it was queued), each marked `not measured` in the first version because the factory counts interventions only as totals with no list of items (the aggregate counters in `apps/stations/src/events/first-pass-metric.ts`); they go live once their items can be listed. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#scope-p-4))
- **FR-011**: The context-eval answered rate (the share of evaluated documents that were answered) is shown as `not measured` in the first version, because context-eval results are kept per document over a rolling set of recent documents, not by 7, 30 or 90 days; it goes live once its items can be listed. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#scope-p-4))
- **FR-012**: The screen sketch (`specs/pdlc-scorecard/sketches/m-ui-1.html`) shows the four real intervention kinds and marks both the interventions and context-eval tiles `not measured`. The sketch is redrawn to match, as the plan decided. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#q-interventions-sketch))
- **FR-013**: Every live figure shows its item count, and `not enough runs` under the threshold. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#scope-p-5))
- **FR-014**: Targets are shown beside the figures as given and are never computed. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#scope-p-7))
- **FR-015**: `not measured` means Lore does not record that outcome per item, so there is nothing to count and no item count is shown; each such tile states its reason in plain words: plan gate, because Lore does not record whether a plan was approved first time; spec gate, because it does not record whether the spec writer stopped for a person; security gate, because no security scanner is chosen so the first-push result is not recorded; straight-through, because it needs all four gates; interventions, because the factory counts them only as totals with no list; context-eval, because results are kept per document, not by time window; idea to ticket queued and merge to deploy, because Lore does not measure them yet. The demo does not wait for any of these. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#p_826d141c-ed43-4faf-9b8c-c887ceeddbf6))
- **FR-016**: `not enough runs` means the outcome is recorded but fewer than 5 items fall in the window; the tile shows the count, for example `3 of 5 needed` (only 3 items exist and at least 5 are required before a percentage or time is shown), so a person can tell a gate that is not recorded (`not measured`, no count) from one recorded but too small. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#p_1abfba0f-1cc5-4312-b7f4-f47ed0d32365))
- **FR-017**: The minimum number of items below which a figure says `not enough runs` is 5 items. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#q-threshold))
- **FR-018**: Unrecorded plan, spec and security gate outcomes are shown as `not measured` rather than delaying the release, because those outcomes are not recorded per item well enough to count first-time passes. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#q-gate-data))
- **FR-019**: Access to the Scorecard is the same as for the Analytics and Spend pages (`bearerScope("read")` with `repoLevel("read", SPANS_REPOS)` as in `apps/lore-api/src/transport/routes/analytics/spend.ts`); the Scorecard adds no new roles or permissions. ([validated by requires read scope, serves a 30-day response on GET /api/analytics/scorecard with an OpenAPI schema, and leaves GET /api/analytics unchanged @a8ac5bd9](apps/lore-api/src/transport/routes/analytics/scorecard.acceptance.test.ts#L48), [validated by refuses a made-up bearer token with 401 and runs no scorecard query @ada17798](apps/lore-api/src/transport/routes/analytics/scorecard.acceptance.test.ts#L257)) ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#p_9bf8e258-97f6-4506-b59d-c12f5f1470a3))
- **FR-020**: The Scorecard drills down from every figure to its runs, and from a run to its run page, pull request and CI checks. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#scope-p-6))

- **FR-008**: The Scorecard MUST reproduce the first-time pass, lead time and cost per merged change definitions already set by the factory-metrics work (`specs/factory-metrics/spec.md`; first-time pass in `apps/stations/src/events/first-pass-metric.ts`, change cost in `apps/stations/src/events/change-cost-metric.ts`, lead time in `apps/stations/src/events/loop-merge-handlers.ts`). ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#constraints-p-1))
- **FR-021**: The Scorecard MUST NOT introduce new definitions, so its figures agree with Grafana. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#constraints-p-1))
- **FR-009**: The Scorecard MUST recompute each live figure when the page is opened, from the floor's run records (`/api/floor-runs`), the tickets and the pull-request reviews, because the factory counts first-time pass, lead time and cost only as totals at merge and stores no per-ticket result. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#q-recompute-or-store))
- **FR-010**: The Scorecard MUST list the items behind each live figure from the same source it recomputes the figure from. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#constraints-p-2))
- **FR-022**: The Scorecard MUST NOT write any new store at merge time, so there is nothing to retain or erase. ([validated by performs only database reads and records no new metric series when serving GET /api/analytics/scorecard @a8ac5bd9](apps/lore-api/src/transport/routes/analytics/scorecard.acceptance.test.ts#L193)) ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#constraints-p-2))
- **FR-011**: When a figure cannot be recomputed and listed per item by the demo, the Scorecard MUST show `not measured` for it rather than a guess. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#constraints-p-2))
- **FR-012**: The Scorecard MUST be served by a new Scorecard request in the analytics service (route registered in `apps/lore-api/src/transport/routes/analytics/analytics-routes.ts`, added by this feature) with a fixed 30 day window, because the existing analytics request answers only day, week, month and all-time windows. ([validated by requires read scope, serves a 30-day response on GET /api/analytics/scorecard with an OpenAPI schema, and leaves GET /api/analytics unchanged @a8ac5bd9](apps/lore-api/src/transport/routes/analytics/scorecard.acceptance.test.ts#L48), [validated by accepts a 30-day response and rejects an unknown tile status @8c928deb](apps/lore-api/src/work/analytics/scorecard-model.test.ts#L5)) ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#constraints-p-3))
- **FR-013**: The Scorecard request MUST reuse the per-repository read limits that analytics already applies (`repoLevel("read", SPANS_REPOS)` and `readableReposOf` in `apps/lore-api/src/transport/http/repo-guard.ts`), so it shows no repository the viewer may not read. ([validated by scopes scorecard queries to the viewer's readable repositories via lowerRepos and excludes unreadable repositories from the response @a8ac5bd9](apps/lore-api/src/transport/routes/analytics/scorecard.acceptance.test.ts#L139)) ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#constraints-p-3))
- **FR-014**: The Scorecard MUST show `not measured` for every gate that has no per-item records: plan-gate and spec-gate outcomes (reopened plans, spec writer stopping for a person) are not recorded per item, and the security gate has no per-item dependency-review result on first push, since the factory-metrics work chose no scanner and counts only open review gaps on merged pull requests. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#constraints-p-4))
- **FR-015**: The Quality gate outcome MUST be recomputed per item when the page opens, as FR-009 sets out. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#constraints-p-4))
- **FR-016**: The delivery plan MUST treat per-item recomputation and listing as the riskiest work, because nothing lists these items today and one working day remains before the demo on 22 December 2026 at 15:00 CET. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#constraints-p-2))

- **FR-008**: Anyone who can open the Analytics and Spend pages MUST be able to open the Scorecard. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#q-access))
- **FR-023**: The customer MUST see the Scorecard live from a signed-in session of the same kind. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#q-access))
- **FR-009**: The Scorecard MUST add no new roles or permissions. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#p_5a9d8656-4559-4ea8-b1f7-45b6f65f5610))
- **FR-010**: The Scorecard MUST count and link only items from repositories the viewer may already read, so a figure MAY differ between viewers. ([validated by scopes scorecard queries to the viewer's readable repositories via lowerRepos and excludes unreadable repositories from the response @a8ac5bd9](apps/lore-api/src/transport/routes/analytics/scorecard.acceptance.test.ts#L139)) ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#p_5a9d8656-4559-4ea8-b1f7-45b6f65f5610))
- **FR-024**: A drill-down link MUST NOT lead to a run the viewer could not already open. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#p_5a9d8656-4559-4ea8-b1f7-45b6f65f5610))
- **FR-011**: Platform Engineering, which owns the factory-metrics work and the analytics API, owns the Scorecard and remains the owning team after the demo. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#ownership-p-1))
- **FR-012**: Sebastian owns the Scorecard page for the demo on 22 December, including if it breaks; there is no separate on-call. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#q-oncall-owner))
- **FR-013**: The team on the floor MUST be told that the Scorecard page reads its run records. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#ownership-p-2))

- **FR-008**: The Scorecard ships as one read-only release without a feature flag, changing nothing about runs, tickets or pull requests, and is withdrawn by removing its link from the side navigation (`apps/web-ui/src/components/shell/nav-groups.ts`). ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#delivery-p-1))
- **FR-009**: A figure, its item count, its `not enough runs` rule and its drill-down MUST ship together. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#delivery-p-2))
- **FR-025**: A figure that cannot be traced to its items MUST NOT appear as a number. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#delivery-p-2))
- **FR-026**: A figure that cannot be traced to its items MUST show `not measured` instead. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#delivery-p-2))
- **FR-010**: The whole page ships on the demo date with every tile in place: only the quality gate, lead time and cost per merged change are live, each with a link to its runs, and every other tile says `not measured` with its reason. Making those tiles live, adding other windows, a single-repository view and a tab bar is follow-up work and does not hold the release. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#delivery-p-3))
- **FR-011**: The demo runs on production data, not a demo dataset. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#q-demo-date))
- **FR-012**: Before the demo, Sebastian checks every live figure against the run records, and the quality gate, lead time and cost per merged change against Grafana, the only figures Grafana also shows (panels asserted in `libs/shared/src/domain/infra-contract/factory-metrics-dashboard.acceptance.test.ts`). ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#p_8585e0a5-c3b3-4bab-90e5-1593f8cda55e), [reviewer](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#q-reviewer-name))
- **FR-013**: The Scorecard reuses, and does not change, the definitions of the factory-metrics story (#3099): lead time (#3100), cost per merged change (#3101), first-time pass for loop tickets (#3102), human interventions (#3103) and open review gaps on merged pull requests (#3106). ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#p_129183c5-3ad0-40de-8fe9-f6796d6312af))
- **FR-014**: Until an issue is raised and delivered that records the plan gate, the spec gate and the security checks on first push per item (no existing issue covers it), those three gates and straight-through stay `not measured`; raising that issue is part of this plan's follow-up. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#p_129183c5-3ad0-40de-8fe9-f6796d6312af))
- **FR-015**: Release risks to guard against: a figure that disagrees with Grafana, a rate computed over too few items, a slow page load across all readable repositories (floor runs read in `apps/lore-api/src/transport/routes/floor/floor-runs.ts`), and links that lead to runs the viewer may not access (read scoping in `apps/lore-api/src/transport/http/repo-guard.ts`). ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#delivery-p-4))

- **FR-027**: For every live figure, the item count displayed on the tile MUST equal the number of items in the list opened by its `View runs` link. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#delivery-p-2), [from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#scope-p-5))
- **FR-028**: The Scorecard page, named "Scorecard" in the side navigation next to Analytics and Spend, answers leadership and investor questions for the last 30 days across the repositories the viewer can read; other windows and a single-repository view are follow-up. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#intent-p-1))
- **FR-029**: The page shows four gates, each with its first-time pass rate: the share of items that went through the gate on the first attempt, with no send-back, no fix round and no person stepping in. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#intent-p-2))
- **FR-030**: Plan gate: the share of plans approved without a validate finding left to fix and without being reopened. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#intent-p-3))
- **FR-031**: Spec gate: the share of spec pull requests merged without the spec writer stopping for a person and without a request for changes. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#intent-p-4))
- **FR-032**: Quality gate: the share of merged loop tickets that passed first time, as the factory's existing first-time-pass count defines it (one run, no test-review send-back, no CI fix, no review fix, no request for changes). ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#intent-p-5))
- **FR-033**: Security gate: the share of merged loop pull requests whose security checks (dependency review, the security findings of Lore's code review) were green on the first push; it shows `not measured` until the first-push result is recorded, because the factory records only the review gaps still open on a merged pull request and no security scanner has been chosen. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#intent-p-6))
- **FR-034**: Straight-through processing is the product of the four gate rates and is shown beside them. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#p_b779fd51-b023-4808-86e7-046981705fcb))
- **FR-035**: Below the gates the page shows median and P85 lead time from a ticket queued to its pull request merged, average cost per merged change, human interventions per merged change by kind, and the context-eval answered rate of the repositories in view; each figure shows how many items it was computed from and says `not enough runs` under the threshold instead of a misleading percentage. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#intent-p-7))
- **FR-036**: In the first version the interventions-by-kind and context-eval answered rate tiles are marked `not measured`, because neither has a list of items behind it yet, and become live figures once such a list exists. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#p_b800ac01-9781-4e35-8fcd-b448c7c0a938))
- **FR-037**: Every number links to the items behind it: from a rate to the list of runs, from a run to its run page, its pull request and its CI checks, so anyone can check a figure against the production record. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#intent-p-8))
- **FR-038**: Targets are shown next to each figure as given, not computed: more than 80% for the plan, spec and security gates, more than 70% for the quality gate, at least 40% straight-through, and one week for idea to production. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#intent-p-9))
- **FR-039**: The first version MUST stay small enough to ship by the customer demo on 22 December 2026 at 15:00 CET, with refinements left as follow-up tickets. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#intent-p-11))
- **FR-040**: The plan's ownership and dependencies are taken from the repository only, because the context graph and memory search were unavailable or empty during drafting, and roughly one working day remains before the demo on 22 December 2026 at 15:00 CET. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#constraints-p-5))

## Sketches

Scorecard page in the side navigation: 30 days, three live figures, the rest not measured
[Scorecard page in the side navigation: 30 days, three live figures, the rest not measured](sketches/m-ui-1.html)

Scorecard reads per-run records, not Prometheus
```mermaid
flowchart LR
  tab["Scorecard page<br/>side navigation"]:::new
  api["Scorecard analytics route<br/>30 day window"]:::new
  tick["Tickets and pull requests"]
  plans["Plans and specs"]
  runs["Floor run and visit records"]
  eval["Context-eval results<br/>not read in the first version"]
  prom["Prometheus factory metrics"]
  graf["Grafana"]
  drill["Run page, pull request, CI checks"]
  tab --> api
  api --> tick
  api --> plans
  api --> runs
  api --> eval
  tab -- "drill-down links" --> drill
  prom --> graf
  prom -. "same definitions, no shared data" .- api
  classDef new fill:#e0f0ff,stroke:#0071e3,stroke-width:2px
```

## Success Criteria

- **SC-001**: The Scorecard page is live in the side navigation beside Analytics and Spend by 22 December 2026 at 15:00 CET, displaying Quality gate, lead time, and cost per merged change across readable repositories for the last 30 days and marking unmeasured metrics as `not measured` with their reason.
- **SC-002**: Every live figure displays its item count (or `not enough runs` below threshold) and links to the underlying runs, run pages, pull requests, and CI checks.

- **SC-003**: Before the demo, Sebastian opens each Scorecard tile by hand and records whether it is live or `not measured`, and compares the totals with Grafana. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#k-scorecard-gates-visible))
- **SC-004**: The day before the demo, each live figure is checked by hand, one figure at a time, against the production record, including that the item count displayed on the figure equals the number of items in the drill-down list its `View runs` link opens, so that anyone can check a number against it and investors can rely on it; a figure passes when its displayed item count equals the number of items in the list behind its `View runs` link (FR-027) and the value recomputed by hand from the run records (`/api/floor-runs`) matches the displayed value. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#k-scorecard-traceable))
- **SC-005**: Before the demo, the Scorecard is checked by hand for figures built on a small count; none shows a percentage or time computed from fewer than 5 items (each shows `not enough runs` with its count, per FR-016 and FR-017), since a misleading percentage would damage trust more than a blank. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#k-scorecard-honest))

## Out of Scope

- Revenue or headcount figures, which Lore does not hold.
- Time from idea to ticket queued and time from merge to deploy, which Lore does not measure yet (shown on the page as `not measured`).
- Time windows other than 30 days and single-repository views, which are left as follow-up work.
- Adding new Prometheus series (`libs/shared/src/outbound/otel/metrics.ts`).

- Revenue and headcount, which Lore does not hold. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#scope-p-9))
- The one-week idea-to-production target is shown but not judged, because idea-to-ticket-queued and merge-to-deploy are `not measured` today. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#scope-p-10))
- New Prometheus series, changes to how the existing Activity and Spend tabs work, and any change to how the gates themselves behave. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#scope-p-11))
- Refinements (trends over time, per-station breakdowns, exports) become follow-up tickets. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#scope-p-12))
- The 7 and 90 day windows, a single-repository view and a tab bar joining the Scorecard with Analytics and Spend are follow-up. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#p_034c6f5c-8e6b-4dfe-8bf2-5c4e747db85d))

- The page names the time from idea to ticket queued and from merge to deploy as `not measured`, and shows no revenue or headcount figures; no new Prometheus series is added, because the figures come from what Lore and the floor already record about runs, tickets and pull requests. ([from plan](https://lore.gcp.re-cinq.com/repos/re-cinq/lore-security/plans/50f1d00c-32a7-4b94-a4f9-5c6ab09027d6#intent-p-10))

## Open Questions

No open questions are raised in the intent section; open questions and follow-up items from later sections are folded in separately.
