# Feature Specification: PR State Visibility

| Field             | Value                                      |
|-------------------|--------------------------------------------|
| Feature           | PR State Visibility                        |
| Branch            | feat/pr-state-visibility                   |
| Status            | In Progress                                |
| Created           | 2026-03-26                                 |
| Updated           | 2026-04-01                                 |
| Owner             | Platform Engineering                       |
| Target            | 2-3 working days                           |

PR State Visibility surfaces a Lore-created PR's live status — draft, failing CI, awaiting review, or merged — directly on the task UI by fetching from GitHub on page load, so developers no longer have to switch to GitHub to see where the PR stands.

## Problem Statement

When developers create a PR through Lore (via pipeline tasks, `/lore-pr`,
or agent delegation), the UI only shows a "PR" link. To understand
whether the PR is draft, failing CI, awaiting review, or merged, they
must context-switch to GitHub. This friction slows PR review cycles.

## Approach: Live Fetch, No DB Changes

The `pipeline.tasks` table already has `pr_url` and `pr_number`. We
don't need new tables or columns. Instead:

1. **Add a `getPRDetails` method** to the `CodePlatform` interface that
   calls `GET /repos/{owner}/{repo}/pulls/{number}` and returns
   structured PR state (draft, checks, reviews, mergeable).
2. **Add a Next.js API route** (`/api/pipeline/[id]/pr-status`) that
   reads the task's `pr_number` + `target_repo`, calls `getPRDetails`,
   and returns computed PR state.
3. **Add a client component** (`apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.tsx`) that fetches `/api/tasks/{id}/pr-status` on mount and
   renders a PR status card (state badge, check results, review status). ([validated by fetches /api/tasks/task-1/pr-status on mount and renders PRStatusBadge and PR link when taskId and PR are set, and renders nothing when absent @afe6f229](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L67), [validated by renders check pass/fail counts and individual check statuses from details.checks without going to GitHub @84d367d7](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L115), [validated by renders review verdicts naming who approved and who requested changes @3dc9016d](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L137), [validated by shows a check without a conclusion by its status and counts it as neither passing nor failing @315e40f0](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L152), [validated by does not list reviews that are neither approvals nor change requests @7bbb7059](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L171), [validated by fetches and shows the card when the run has a PR number but no PR URL @c824d1d2](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L194), [validated by shows Status unavailable instead of PR details when the pr-status route answers 500 with an error body @ff35a562](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L206), [validated by shows Status unavailable instead of PR details when the pr-status fetch rejects @b5c3c284](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L228), [validated by shows Status unavailable instead of PR details when the pr-status body is not PR details (no checks or reviews arrays) @478e2332](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L250), [validated by passes an abort signal to the pr-status request and shows Status unavailable instead of PR details when it times out @df725afc](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L276))
4. **Add an MCP tool** (`lore_get_pr_status`) so agents can query PR state
   programmatically.

The UI fetches live from GitHub once on each page load: it does not poll
while the page stays open and keeps nothing between loads. If GitHub is
down, show "Status unavailable" with the existing PR link as fallback,
labelled with the PR number, or with its URL when the number is unknown. ([validated by shows "Status unavailable" with the fallback PR link when pr-status answers 500 or rejects @5cc41372](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.unavailable.acceptance.test.tsx#L39), [validated by shows "Status unavailable" with the fallback PR link when pr-status returns malformed JSON or times out @7a0a9189](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.unavailable.acceptance.test.tsx#L69), [validated by shows #prNumber fallback text when prUrl is null, and renders nothing when taskId or PR metadata is absent @028d6aa3](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.unavailable.acceptance.test.tsx#L111), [validated by resets unavailable and loaded PR state cleanly when taskId changes @f5d8165e](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.unavailable.acceptance.test.tsx#L155), [validated by shows "Status unavailable" when pr-status answers a non-OK status whose body is shaped like PR details @1647479c](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.unavailable.acceptance.test.tsx#L180), [validated by shows "Status unavailable" when pr-status answers 200 with a body that is not JSON @708c88d4](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.unavailable.acceptance.test.tsx#L195), [validated by ignores a late pr-status answer for a previous taskId after the run switches task @b23d4e76](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.unavailable.acceptance.test.tsx#L213), [validated by labels the fallback link with '#42' when both prUrl and prNumber are set @dde93d06](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.unavailable.acceptance.test.tsx#L246), [validated by labels the fallback link with the PR URL, with no '#', when prNumber is null @7406510f](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.unavailable.acceptance.test.tsx#L260), [validated by fetches pr-status once per page load, not again ten minutes later, and again on the next load @b59b003f](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.unavailable.acceptance.test.tsx#L276))

## PR State Enum

Computed from the GitHub API response, not stored:

```typescript
type PRStatus =
  | 'draft'
  | 'open'
  | 'checks-failing'
  | 'changes-requested'
  | 'approved'
  | 'merged'
  | 'closed';
```

**State determination:**
```
if pr.merged       → 'merged'
if pr.state=closed → 'closed'
if pr.draft        → 'draft'
if any check failing → 'checks-failing'
if any review = changes_requested → 'changes-requested'
if any review = approved and checks pass → 'approved'
else → 'open'
```

## What Changes

### 1. `agent/src/platform.ts` — New interface method

```typescript
interface PRDetails {
  number: number;
  title: string;
  state: string;          // open, closed
  draft: boolean;
  merged: boolean;
  mergeable: boolean | null;
  html_url: string;
  checks: Array<{ name: string; status: string; conclusion: string | null }>;
  reviews: Array<{ user: string; state: string; submitted_at: string }>;
  computed_status: PRStatus;
}

// Add to CodePlatform interface:
getPRDetails(repo: string, prNumber: number): Promise<PRDetails>;
```

### 2. `agent/src/github.ts` — Implementation

Call `pulls.get`, `checks.listForRef`, and `pulls.listReviews` in
parallel. Compute `computed_status` from the results.

### 3. `web-ui/src/app/api/pipeline/[id]/pr-status/route.ts` — API route

Server-side route that:
- Reads task from DB (get `target_repo`, `pr_number`)
- Calls GitHub API via the platform abstraction
- Returns JSON with PR details

### 4. `apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.tsx` — Client component

Fetches `/api/tasks/{id}/pr-status` on mount and renders: ([validated by fetches /api/tasks/task-1/pr-status on mount and renders PRStatusBadge and PR link when taskId and PR are set, and renders nothing when absent @afe6f229](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L67), [validated by renders check pass/fail counts and individual check statuses from details.checks without going to GitHub @84d367d7](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L115), [validated by renders review verdicts naming who approved and who requested changes @3dc9016d](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L137))
- Status badge (color-coded) ([validated by fetches /api/tasks/task-1/pr-status on mount and renders PRStatusBadge and PR link when taskId and PR are set, and renders nothing when absent @afe6f229](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L67))
- Check results (pass/fail count) ([validated by renders check pass/fail counts and individual check statuses from details.checks without going to GitHub @84d367d7](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L115))
- Review status (approved by, changes requested by) ([validated by renders review verdicts naming who approved and who requested changes @3dc9016d](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L137))
- PR link ([validated by fetches /api/tasks/task-1/pr-status on mount and renders PRStatusBadge and PR link when taskId and PR are set, and renders nothing when absent @afe6f229](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L67))

### 5. `mcp-server/src/index.ts` — New MCP tool

`lore_get_pr_status(repo, pr_number)` — calls GitHub API, returns same
`PRDetails` structure. Agents use this to check PR state.

### 6. Pipeline list view enhancement

On `web-ui/src/app/pipeline/page.tsx`, for tasks with `pr_url`,
show a small status indicator next to the PR link (fetched client-side).

## Out of Scope

1. **DB caching / polling** — Phase 1. Live fetch is sufficient now.
2. **GitHub Issue state sync** — Already works via task events.
3. **Webhook integration** — Not needed for live fetch.
4. **Auto-merge** — Separate feature.
5. **PR comment parsing** — Separate feature.
6. **State history / analytics** — Requires DB; deferred.

## Acceptance Criteria

1. The run list shows a live PR status badge when a PR exists

2. Check results (pass/fail) visible without going to GitHub ([validated by renders check pass/fail counts and individual check statuses from details.checks without going to GitHub @84d367d7](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L115))

3. Review status (who approved, who requested changes) visible ([validated by renders review verdicts naming who approved and who requested changes @3dc9016d](apps/web-ui/src/app/assembly-runs/[id]/PRStatusCard.acceptance.test.tsx#L137))

4. MCP tool `lore_get_pr_status` returns structured PR state
5. _(Removed 2026-10-05 with the task page and its PR status card: the run list keeps the badge.)_

6. No database migrations required
