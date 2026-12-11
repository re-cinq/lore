---
title: Plan a feature
description: Write a feature as a plan with Lore's planning agent, approve it, review the spec pull request it opens, and follow the tickets Lore files from the merged spec to merged code.
sidebar:
  order: 4
---

This tutorial is for a product manager, or anyone who knows what a feature should do but does not want to write the engineering spec by hand. You write what you want in plain words. By the end you have an approved plan, a merged spec in the repository, and tickets that Lore's implementation loop or an engineer turns into pull requests.

You need access to the repository in Lore's web UI, and the repository must be onboarded. You never need to know the spec format.

The whole journey:

```text
+ Plan ──▶ write with the agent ──▶ Validate ──▶ Approve ──▶ spec pull request
                                                                   │ a person merges
                                                                   ▼
          merged code ◀── pull request ◀── implementation ◀── tickets filed
```

## 1. Start a plan

Open the web UI, pick the repository, open its **Plans** tab and click **+ Plan**. Fill in the form:

| Field | What to write |
| --- | --- |
| Title | a short name for the change |
| Template | the kind of plan. `feature` is the default |
| What you already know | what should change, for whom, and why, in plain words. It becomes the plan's intent |
| User story | optional: an issue URL, or its number |

For example:

```text
Customers want to download their invoices as a CSV file, one row per invoice line,
for one month or for a date range they choose.
```

Click **Create plan**. The plan opens as a shared document.

## 2. Write the plan with the agent

Creating the plan starts its planning line, the `feature-planning` [assembly line](https://re-cinq.github.io/floor/concepts/assembly-line/). The planning agent reads the repository's context and drafts each section into the plan while you watch. Anyone with access to the repository can open the same plan and write in it beside you.

Where the agent cannot decide something alone, it adds a question to the plan. Answer it in the plan. When a section is not right yet, use that section's **Refine** to send it back to the agent, which edits it in place.

## 3. Validate the plan

When the plan reads right, click **Validate the plan**. A validator agent reads the plan against the repository and puts its findings on the sections they concern: statements that disagree with each other, claims the code contradicts, and gaps such as a dependency with no issue or a measure with no source. Fix them, **Refine** helps here, then validate again.

## 4. Approve the plan

Click **Approve plan**. Lore refuses while a finding is still unresolved, and the page says how many remain. Once approved, the plan is read-only.

To change it later, click **Reopen plan**. The plan goes back to drafting, and the next approval updates the spec pull request, or opens a new one when the spec already merged.

## 5. Review the spec pull request

Approval moves the same planning line on. It works out which specs in the repository the plan changes, writes them under `specs/`, and opens a spec pull request. If the spec writer hits a decision only people can make, the plan page shows its question with the steps to answer it: reopen the plan, write the answer into it, and approve again.

An engineer reviews the spec pull request like any other: are the scenarios right, are edge cases missing? They fix what the agent got wrong and merge it. The spec now lives on the default branch.

## 6. Watch the tickets get filed

Every spec merged to the default branch as `specs/<name>/spec.md` starts a run of the `spec-tickets` line. It splits the spec into one story issue and a task issue per piece of work, and files them on the repository:

| Issue | Labels |
| --- | --- |
| story | `lore-managed`, `user-story` |
| task | `lore-managed`, a `priority:*` label (`priority:medium` unless the split chose one), and `lore:blocked` when the task needs a person |

Each issue links the spec lines and the plan passages it implements. Before filing, the line searches the repository's issues and drops a task an open issue already holds or a closed one already finished. A later merge of the same spec rewrites the issues the line filed before instead of filing them again.

This is the **Spec tickets** loop on the repository's Loops tab. It is on unless someone switched it off. With it off, a merged spec files no tickets.

A spec splits cleanly into tickets when it says what to build and decides what it can:

- Rules about the document itself, such as who owns it or who signs it off, are not work. The story issue lists them under "Not ticketed", and no ticket is filed for them.
- A choice the code already answers is decided from the code. The ticket states it on an `Assumed:` line with the file it came from, and you can correct it on the ticket.
- Mark a real open question as one, under Open Questions, in one sentence. Only a question the code cannot answer holds a ticket for a person.
- Write acceptance a developer can show done in the code, a test or CI. "The product owner confirms" is not acceptance.

## 7. The tickets get implemented

The task issues are backlog tickets. Where the repository has the implementation loop switched on, Lore works them one at a time in priority order. A ticket with `lore:blocked` waits until a person does the part it needs and removes the label. See [Hand work to the implementation loop](/lore/use/implementation-loop/).

An engineer can also take a ticket and implement it in Claude Code with Lore connected. When the change is ready, `/lore-pr` reads the spec, the diff against `main` and the ADRs the change touches, drafts the pull request description, shows it for one round of edits, then pushes the branch and opens the pull request with `gh pr create`.

## 8. Review and merge

Where the repository has the **Code review** loop switched on, Lore reviews every pull request when it opens and again after each push. When someone with `write` on the repository requests changes, Lore answers on the pull request. A person merges, or the auto-merge loop does where the repository switched it on.

## Where to go next

- [Hand work to the implementation loop](/lore/use/implementation-loop/): how the loop orders and works tickets.
- [Connect Claude Code to Lore](/lore/use/connect-claude-code/): for the engineer who implements a ticket by hand.
