---
title: Onboard a repository
description: Add a repository to Lore, what onboarding sets up and commits, what to do when it fails, and how its workflows stay current.
sidebar:
  order: 1
---

This page is for the person who runs a Lore install. Onboarding is how a repository joins Lore. It sets up the repository on GitHub, opens one pull request with the files Lore needs, and starts the first ingestion of its specs, decisions and tests. Until its onboarding pull request has merged, Lore's loops do no work on the repository.

## Who can onboard

| Action | Who can do it |
| --- | --- |
| Onboard a repository for the first time | a person with write access to the repository. The Lore GitHub App must be installed on it |
| Onboard it again with **Update setup**, once its onboarding pull request has merged | an administrator of the repository |
| Mark a repository set up by hand as onboarded | an administrator of the repository |

The permissions the App needs are listed in [Create the GitHub App](/lore/install/github-app/).

## Onboard from the web UI

1. Open **Add repo** at the bottom of the sidebar (the `/onboard` page).
2. Type the repository as `owner/name`, or pick one of the suggestions. The suggestions are the repositories the GitHub App can see.
3. Press **Open onboarding PR**.

The page lists the repositories that are already onboarded beside the button.

## Onboard from Claude Code

A developer whose Claude Code is connected to Lore can ask for it in plain words:

```bash
claude "onboard acme/my-service to lore"
```

Claude calls the `lore_onboard_repo` tool, which makes the same request as the web page, with the same access rules. Agent pods are never offered this tool.

## What onboarding sets up before the pull request opens

Onboarding runs as an assembly line on [the floor](https://re-cinq.github.io/floor/start/what-is-floor/). Its first station prepares the repository on GitHub:

| What | Details |
| --- | --- |
| Labels | `lore`, `lore:implementation`, `priority:high`, `priority:medium`, `priority:low`, `lore:blocked`, and the `triage: ...` labels the issue triage loop uses |
| Webhook | on a first onboarding, lore-api creates the repository's webhook as the GitHub App, pointed at `https://<api host>/api/webhook/github` |
| Variable `LORE_INGEST_URL` | the public lore-api address the repository's CI posts to |
| Variable `LORE_CI_AUTH` | how the repository's CI signs in to Lore: `identity` (GitHub's OpenID Connect token) or `token` (a key of its own) |
| Secret `LORE_INGEST_TOKEN` | the repository's own CI key, written only on an install whose CI signs in with a token |

Nobody sets these by hand. Every onboarding run writes them again, so **Update setup** repairs a repository whose values went wrong.

On a first onboarding no pull request opens when the variables, or the secret on an install with a key per repository, could not be written. The run fails and says what is missing.

## What the pull request contains

Lore commits its own files to the branch `lore/onboard/<id>` first. Then an agent reads the repository and writes the files it does not have yet. A file the repository already has is left alone, except Lore's own files, which are brought up to date. Onboarding a repository that already has some of these files is safe.

### Files Lore commits

The same content for every repository.

| File | Purpose | When it is written |
| --- | --- | --- |
| `.github/workflows/lore-ingest.yml` | sends what changed to Lore on every push to the default branch | always, when it differs from Lore's copy |
| `.github/workflows/lore-trace-impact.yml` | checks which spec statements a pull request touches | always, when it differs from Lore's copy |
| `.github/ISSUE_TEMPLATE/lore-implementation.yml`, `lore-review.yml`, `lore-general.yml` | issue forms for Lore | always, when they differ from Lore's copy |
| `.github/ISSUE_TEMPLATE/config.yml` | the issue template chooser | only when absent |
| `.claude/settings.json` | a SessionStart hook that tells Claude Code to call `lore_assemble_context` first | only when absent |

### Files the agent writes

Each one only when the repository does not have it.

| File | Purpose |
| --- | --- |
| `AGENTS.md` | the order to read context in, the build, test and lint commands, and the conventions, for AI agents |
| `adrs/ADR-NNN-<slug>.md` | starter decision records read from the code, only when the repository has no `adrs/` or `docs/` folder |
| `.specify/spec.md` | a specification of what the repository does today |
| `.github/PULL_REQUEST_TEMPLATE.md` | a pull request template with Why, What Changed, Alternatives Considered, ADRs and Testing sections |
| `.github/workflows/pr-description-check.yml` | a CI check that the pull request description has those sections |
| `.lore/test-commands.yml` | a suggested manifest of the repository's test commands, only when the repository declares none |
| `.github/workflows/lore-tests.yml` | runs the repository's tests and posts the results to Lore |

Onboarding never writes `CLAUDE.md`. The repository's owners write it.

Anything onboarding could not set up is listed in the pull request. Review the pull request and merge it.

## The first ingestion starts by itself

The last station of the onboarding run enables `lore-ingest.yml` and `lore-tests.yml` if they are disabled and dispatches both on the default branch, so the first full ingestion starts at once. When the onboarding pull request merges, Lore dispatches them again. After that, every push to the default branch is ingested by the repository's own CI.

Dispatching a workflow needs the GitHub App's Actions permission at Read and write. Without it the station reports a gap and does not fail, and the ingestion starts with the next push instead.

## When onboarding fails

| What you see | What to do |
| --- | --- |
| The repository's Loops tab says "Onboarding failed:" with a reason and a **Retry onboarding** button | fix the reason, then press the button. The banner shows when the implementation loop is switched on and the onboarding pull request has not merged |
| The Loops tab says "This repo has not been onboarded yet." with **Onboard this repo** | nobody has onboarded it. Press the button |
| You opened and merged an onboarding pull request by hand | name its branch `lore/onboard/<anything>`. Lore checks every minute for such a merged pull request, records it as the repository's onboarding pull request and starts the first ingestion |
| The repository was set up entirely by hand, with no such pull request | an administrator presses **This repository is onboarded** on the repository's Settings page. The audit log records who did it as `repo_marked_onboarded` |
| The repository was renamed on GitHub while its onboarding ran | that run fails, possibly with its pull request already open. Close the pull request and onboard the repository again under its new name |

## Keep Lore's workflows current

A Lore release can change `lore-ingest.yml`. Lore then opens a pull request titled "Update Lore workflows" in each onboarded repository whose copy is missing or out of date. The check runs every hour and opens at most 25 pull requests per pass, so a large organization is covered over a few hours. Someone with write access to the repository merges it.

Two buttons do this work at once for one repository:

| Button | Where | Who | What it does |
| --- | --- | --- | --- |
| **Update workflows** | the repository's overview page, while its ingest workflow is missing or stale | write access to the repository | asks Lore to open the "Update Lore workflows" pull request now. It sets no variable, secret or webhook |
| **Update setup** | the home page, with the number of repositories that need it | admin on the repository | onboards each listed repository again: rewrites the labels, variables and secret, sets the webhook, opens a pull request only for Lore files that differ, and starts the ingest workflows |
