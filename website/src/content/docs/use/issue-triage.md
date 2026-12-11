---
title: Issue triage
description: How Lore triages an issue labelled for triage, what each triage label means, when Lore comments, and how a person hands a triaged issue to the implementation loop.
sidebar:
  order: 5
---

This page is for maintainers of a repository that uses Lore's issue triage. Triage takes an issue someone reported, checks whether it is already fixed, tries to reproduce it, finds its cause and decides what it is, before a person spends time on it. It ends by labelling or closing the issue, splitting it into tickets, or waiting for a person to decide.

Triage never implements anything. A person hands a confirmed bug to the [implementation loop](/lore/use/implementation-loop/).

## Start triage on an issue

Add either label to an open issue:

| Label | Created by onboarding |
| --- | --- |
| `triage: needs-triage` | yes |
| `lore:triage` | no. Create it on the repository if you want to use it |

The label starts a run at once. A sweep also runs every 2 minutes and starts a run for each issue whose only triage label is `triage: needs-triage`, oldest first, with at most 3 runs working at a time per repository (a run waiting for a person does not count), so an issue whose label arrived while Lore was not listening is still triaged. One issue never gets two runs at once.

Triage runs only where the repository's **Issue triage** loop is on. It is on unless someone switched it off on the repository's Loops tab. With it off, the label does nothing.

## What happens to the issue

Each issue becomes one run of the `issue-triage` [assembly line](https://re-cinq.github.io/floor/concepts/assembly-line/):

```text
issue labelled for triage
  │
  ▼
already implemented? ── yes, with passing CI tests ──────────▶ close the issue
  │       └─────────── only a person can tell ───────────────▶ wait for a person
  │ partly, no, or not proven
  ▼
reproduce ── needs more detail ──▶ triage: needs-reproduction, comment, stop
  │      ├── could not reproduce ─▶ triage: unable-to-reproduce, comment, stop
  │      └── cannot try safely ───▶ triage: skipped, stop
  │ reproduced: triage: reproduced
  ▼
diagnose (find the cause in the code): triage: diagnosed
  │
  ▼
verify against the specs and docs
  ├── genuine bug ──────▶ wait for a person
  ├── obsolete ─────────▶ close the issue if CI tests prove it, else wait for a person
  ├── not actionable ───▶ triage: not-actionable, comment, stop
  └── too large ────────▶ split into a story and task issues, stop
```

1. **Already implemented?** The run reads the issue, its comments and the CI test results recorded for the default branch, and checks the issue against the code. An issue the code already resolves, with passing CI tests to prove it, is closed with a comment that says what resolved it. When only a person can tell, the run waits for a person. Otherwise it goes on.
2. **Reproduce.** An agent tries to reproduce the report in a checkout of the repository, or in a reproduction repository the issue names. A later comment from the reporter counts over the opening post.
3. **Diagnose.** An agent traces the reproduced bug to its cause in the code and writes a short diagnosis.
4. **Verify.** An agent checks the issue against the repository's specs and docs and decides whether it is a genuine bug, obsolete, not actionable, or too large for one change.
5. **Split a large issue.** An agent splits it into a story and small tasks, each with acceptance criteria and a test plan. Lore files a story issue with one sub-issue per task. The tasks get `triage: needs-priority` and no priority label, so none of them reaches the implementation loop until a person picks one.

An obsolete verdict closes the issue only when passing CI tests prove the behavior. Without that proof, the issue waits for a person instead.

## Hand a confirmed bug to the implementation loop

A genuine bug, or an issue the run could not settle, waits on the issue for a person to decide whether it is worth implementing. To hand it over, add `lore:implementation` or any `priority:*` label. Either one releases the waiting run and queues the issue for the implementation loop.

## Triage again after more detail

When a person comments on a `triage: needs-reproduction` or `triage: unable-to-reproduce` issue, for example the reporter adding the missing detail, Lore removes the waiting label and adds `triage: needs-triage`, and the next sweep triages the issue again. A comment from a bot account does not. The new run reads the issue's comments, and a later comment from the reporter counts over the opening post.

## The triage labels

| Label | Applied when | Verdict posted as a comment |
| --- | --- | --- |
| `triage: needs-triage` | by a person, to ask for triage or to ask again | no |
| `triage: needs-reproduction` | the report lacks a detail or a reproduction repository the agent needs. The comment says exactly what to provide | yes |
| `triage: unable-to-reproduce` | the report is complete but the failure did not happen. The comment says what was tried | yes |
| `triage: reproduced` | the agent reproduced the failure as described | no |
| `triage: skipped` | the agent could not try safely, for example because the issue needs hardware or a service the sandbox does not have | no |
| `triage: diagnosed` | the agent found the cause in the code | no |
| `triage: not-actionable` | verify decided the behavior is intended or documented. The comment names the spec or ADR section that settles it | yes |
| `triage: failed` | a step of the run broke or gave no answer | no |
| `triage: needs-priority` | on each task issue filed from a large issue, in place of a priority label. Onboarding does not create it. GitHub creates it the first time Lore files an issue with it | no |

A closed obsolete issue carries no triage label of its own: its closing comment names what resolved it.

When a run stops because the model ran out of credit, Lore does not add `triage: failed`. It pauses the Issue triage loop instead, and the issue stays waiting for triage until someone resumes the loop on the Loops tab.

## Where to watch it

Each run is listed on **Assembly Runs**, `/assembly-runs?repo=owner/name`, like every other run. The repository's Loops tab, `?loop=triage`, shows the issues waiting for triage, the ones a run works on, the ones waiting for a person, and the ones split into tasks that wait for a priority.
