---
title: Hand work to the implementation loop
description: Label a GitHub issue and Lore's implementation loop writes the tests and the code, opens a pull request and keeps it mergeable. How to queue a ticket, how the loop picks the next one, and where to watch it.
sidebar:
  order: 3
---

This page is for anyone who wants Lore to implement a GitHub issue. You label the issue, and the implementation loop turns it into a reviewed pull request. There is no task to create and no form to fill in: the label is the whole request.

## Before you start

- The repository is onboarded. See [Onboard a repository](/lore/run/onboard/).
- The implementation loop is switched on for the repository. It is off until someone switches it on, on the repository's **Loops** tab in the web UI.
- The repository has Lore's webhook. Onboarding installs it. See [The webhook the loop needs](#the-webhook-the-loop-needs).

## Queue an issue

Add one of these labels to an open issue:

| Label | Where it comes from |
| --- | --- |
| `lore` | the default dispatch label. A repository can name another one in its `dispatch_label` setting, and then that one is used instead |
| `lore:implementation` | onboarding creates it on every repository |

Lore then:

- adds `priority:medium` when the issue has no priority label yet
- comments `Queued for Lore's implementation loop at priority:medium` (or the priority it carries), and says the loop picks it up in priority order
- comments instead that the loop is switched off for the repository, when it is, and nothing picks the ticket up until someone switches it on
- comments `Already being worked on: task <id>` and queues nothing, when a task already works that issue

A priority label on its own also puts an issue in the queue. You need no second label.

A `lore:triage` or `triage: needs-triage` label starts [issue triage](/lore/use/issue-triage/) instead.

## Set the priority

| Label | Effect |
| --- | --- |
| `priority:high` | worked first |
| `priority:medium` | worked after every `priority:high` ticket |
| `priority:low` | worked when nothing else is queued |
| `lore:blocked` | the loop adds it when a ticket gets stuck. The ticket leaves the queue until a person removes the label |

Onboarding creates all four labels.

## How the loop picks the next ticket

A ticket is in the queue when it is open, has exactly one `priority:*` label and has no `lore:blocked` label. A ticket with two priority labels, or one the loop parked, is held: the Loops tab lists it with the reason, and the loop leaves it alone. The loop also skips a ticket a task already works on and starts the next one.

The loop works one ticket of a repository at a time. It sorts the queue by a list of criteria. It compares two tickets on the first criterion and looks at the next one only when they tie. The default list is `priority`, then `age`: every `priority:high` ticket comes before any `priority:medium` one, and within a priority the oldest goes first.

| Criterion | Order |
| --- | --- |
| `priority` | `priority:high`, then `priority:medium`, then `priority:low` |
| `age` | oldest issue first. An issue with no creation date goes last |
| `unblocks` | the issue that blocks the most other issues first, counted from GitHub's issue dependencies ("blocked by" and "blocking") |
| `size` | `size:S`, then `size:M`, then `size:L`, then issues with no size label |

A repository changes the list in its settings under `backlog_ranking.criteria`, with no code change:

```json
{ "backlog_ranking": { "criteria": ["priority", "unblocks", "size", "age"] } }
```

That repository still works high priority first, but among tickets of the same priority it starts with the one that unblocks the most others, then the smallest, then the oldest. When you set it:

- Unknown names are dropped. A list that ends up empty, or a value that is not a list, falls back to the default.
- A criterion you leave out is not used. Leave out `priority` and the label only lets a ticket into the queue. It no longer decides the order.
- Tickets that tie on every criterion keep the order GitHub listed them in. End the list with `age` to make the pick predictable.

To see what the loop would start next without starting it, ask Claude Code, which calls the `lore_next_ready_issue` tool with `{ "repo": "owner/name" }`. It answers with the issue and a `because` field that names the criterion that chose it, or with `{ "issue": null, "reason": ... }` when nothing is ready.

## What the loop does with a ticket

Each ticket becomes one run of the `implementation-loop` [assembly line](https://re-cinq.github.io/floor/concepts/assembly-line/) on the floor. In plain words, the run:

1. Checks whether a merged pull request already did the ticket. If one did, it closes the ticket and stops.
2. Writes acceptance tests that fail today and say what done means for the ticket. It writes no production code yet. A ticket that is unclear, or already resolved, ends here with a comment that says why.
3. Opens a draft pull request, so the pull request's own CI judges every later step.
4. Works in rounds. Each round is one red, green, refactor step toward the acceptance tests, pushed and then judged by CI. A red build goes back for another round, and a build that stays red goes to a repair step.
5. Once CI is green, reviews the tests the rounds wrote for the refusals the change owes, such as bad input or a caller with no right to ask, and sends missing ones back to a round.
6. Writes the pull request's title and description, rebases the branch onto main when it fell behind, and marks the pull request ready for review.
7. Waits until the branch is on current main, CI is green, Lore's review asks for no changes and no review thread is open. A branch that fell behind or has conflicts is rebased, red CI and Lore's requested changes are fixed. A person's open review thread ends the run for people to settle.

The loop never merges. A person merges, or the auto-merge loop where the repository switched it on.

After the run ends, the loop keeps its pull request mergeable. When main moves or CI on the pull request turns red, Lore starts a short run that rebases or fixes it.

## Track what Lore is doing

| Where | What you see |
| --- | --- |
| the repository's **Loops** tab, `?loop=implementation` | the tickets the loop has queued, works now, parked or holds, each with its reason. A loop that is on but starts nothing says why, for example that the onboarding pull request has not merged |
| **Assembly Runs**, `/assembly-runs?repo=owner/name` | the repository's runs, live, with the stage each one is at. Open a run to see each station, its log and the agent's turns |
| GitHub, `label:lore-managed` | the issues Lore filed, for example from an approved plan. Story issues also carry `user-story` |
| Claude Code | `lore_list_runs`, `lore_get_run` and `lore_get_run_node_logs` read the same runs. See [Tools](/lore/use/tools/#runs-and-tasks) |

To retry a failed task from Slack, see [Agents and Slack](/lore/run/agents-and-slack/).

## The webhook the loop needs

Lore learns about labels, pushes and CI from a GitHub webhook on each repository. Onboarding installs it. Its address is the one the install sets in `LORE_WEBHOOK_URL`, and Lore checks each delivery's signature against the repository's own secret first, then the install's shared `LORE_WEBHOOK_SECRET`. The repository's overview in the web UI says whether its webhook is set up right.

The webhook must send these events:

| GitHub event | What Lore does with it |
| --- | --- |
| Issues | queues a labelled issue, starts or releases issue triage, and copies changed issues into Utopia when it is on |
| Issue comments | `@lore review` in a pull request's conversation, from someone with `write` on the repository, asks for a review, even with the review loop off. Comments on issues start nothing |
| Pull requests | starts a review when a pull request opens, is reopened or marked ready, and a re-check after each push, when the repository's review loop is on. Cancels the review runs of a pull request that closes |
| Pull request reviews | a request for changes from someone with `write` on the repository starts Lore's reply on the pull request |
| Pull request review comments | `@lore review` in a review comment asks for a review the same way |
| Pushes | a push to main keeps loop pull requests up to date, reads the repository's `.lore/` folder, and copies new commits into Utopia when it is on |
| Check suites | a finished build re-checks a reviewed pull request, and fixes a loop pull request whose CI turned red |
| Repository | follows a repository GitHub renamed |
| Releases | copies a published release into Utopia when it is on |
| Branch or tag creation | copies a new tag into Utopia when it is on |

## Call Lore from your own code

A script or a service reads Lore through `@re-cinq/lore-sdk`, a typed client of the Lore API on npm. It builds context for a question, writes and searches memory, reads runs and loops, and reads and files issues, with a scoped token an administrator creates for it. Start at [Install and authenticate](/lore/sdk/install/), which lists the scope each call needs.
