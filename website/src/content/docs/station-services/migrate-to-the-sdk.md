---
title: Move to the SDK
description: Replace the floor client's reads and your own GitHub token with @re-cinq/lore-sdk, call by call, so a station service holds one Lore API token.
sidebar:
  order: 7
  label: Move to the SDK
---

From Lore 2.7.0 a station service reads the floor, works on issues and changes a repository through `@re-cinq/lore-sdk`, with one Lore API token. This page maps each call a service makes today with `@re-cinq/floor-client` or with its own GitHub token to the SDK method that replaces it.

## What you hold before and after

| | Before | After |
| --- | --- | --- |
| Reading runs, bags, visits and blobs | `FLOOR_SERVICE_TOKEN`, which administers the whole floor | a Lore API token with `read` |
| Answering a waiting visit | `FLOOR_SERVICE_TOKEN` | a Lore API token with `write` |
| Issues, branches, commits, pull requests | your own GitHub token | the same Lore API token; Lore's GitHub App makes the change |
| Starting a line | `LORE_LINE_START_TOKEN` | unchanged |
| Claiming and reporting your stations' visits | `FLOOR_SERVICE_TOKEN`, in `@re-cinq/floor-station` | unchanged |

The last row matters: the worker of `@re-cinq/floor-station` still takes `FLOOR_SERVICE_TOKEN`. A process that runs stations keeps it. A process that only reads the floor, answers visits, starts lines and works on repositories needs no floor credential and no GitHub token.

The token reaches onboarded repositories only. On any other repository a call is answered `not_found`. See [Install and scopes](/lore/sdk/install/) for how to mint it and which scope each method needs.

## Set up the client

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();
const repo = lore.project("acme/payments");

console.log((await repo.git.repository()).defaultBranch);
```

`LoreClient.fromEnv` reads `LORE_API_URL` and `LORE_TOKEN`.

## Floor reads

| With `@re-cinq/floor-client` | With the SDK |
| --- | --- |
| `runs.get(id)`, for the bag and the run's outcome | `lore.runs.bag(id)` |
| `runs.list({ open: true })` | `lore.runs.list({ open: true })`; each row carries its `startItems` |
| `stationRuns.list({ runId, node })` | `lore.runs.visits(id, { node })` |
| `events.post({ name: "station_run.reported", … })` to answer a waiting visit | `lore.runs.answerVisit(id, visitId, { name, payload, dedupeKey })` |
| `blobs.get(hash)` | `lore.blobs.get(hash, { run })` |
| `blobs.put(bytes)` | no SDK method: a station stores bytes with `tools.produce` during its visit |

Three things differ from the floor client:

- `runs.answerVisit` takes one event name, `station_run.reported`, the event that answers a waiting visit. It posts no other event.
- `blobs.get` takes the run the blob belongs to. Lore answers a blob only when that run references it, and only up to 8 MiB.
- A run of one of Lore's own lines cannot be answered.

[Runs](/lore/sdk/runs/) has an example of each.

## Issues

| With your GitHub token | With the SDK |
| --- | --- |
| list issues by state and label | `repo.issues.list({ state, labels })`; `state` is `open`, `closed` or `all` |
| get an issue | `repo.issues.get(number)` |
| create an issue | `repo.issues.create({ title, body, labels })` |
| edit the title or body, replace the labels, close or reopen | `repo.issues.update(number, { title, body, labels, state })` |
| add labels | `repo.issues.addLabels(number, labels)` |
| remove a label | `repo.issues.removeLabel(number, label)` |
| list an issue's comments | `repo.issues.comments(number)`; each carries its author's login and GitHub id |
| add a comment | `repo.issues.comment(number, body)` |
| read a collaborator's permission | `repo.issues.canWrite(login)` |

A comment or an issue the SDK writes is authored by Lore's GitHub App, not by a person or by your old token's account. Code that looked for its own earlier comments by author should compare with `repo.git.login()`. A comment a person wrote keeps that person as its author, so an approval check still reads who approved.

[Issues](/lore/sdk/issues/) has an example of each.

## Git

| With your GitHub token | With the SDK |
| --- | --- |
| get the repository's default branch and visibility | `repo.git.repository()` |
| list the organisation's repositories | `lore.projects.organisation()` |
| get a file's content at a ref | `repo.git.file(path, { ref })` |
| get a branch's head | `repo.git.branch(name)` |
| compare two refs | `repo.git.compare(base, head)`, with `{ commits: true }` for the commits too |
| get one commit with its parents | `repo.git.commitInfo(sha)` |
| list commits of a ref | `repo.git.commits({ ref, limit })` |
| list a commit's files | `repo.git.commitFiles(sha)` |
| list a pull request's files | `repo.git.pullFiles(number)` |
| list check runs and commit statuses of a ref | `repo.git.checks(ref)` |
| find the open pull request of a branch | `repo.git.pulls.openForHead(branch)` |
| find the last closed pull request of a branch | `repo.git.pulls.lastClosedForHead(branch)` |
| list the pull requests of a branch | `repo.git.pulls.forHead(branch, { state })` |
| get a pull request | `repo.git.pulls.get(number)` |
| read the authenticated login | `repo.git.login()` |
| create a ref | `repo.git.createBranch(name, sha)` |
| force-update a ref | `repo.git.resetBranch(name, sha, { expectedSha, backupTag })` |
| create blobs, a tree and a commit, then update the ref | `repo.git.commit(branch, { message, changes, expectedHeadSha })` |
| create a pull request | `repo.git.pulls.create({ branch, title, body, base, draft, labels })` |
| edit, close or reopen a pull request | `repo.git.pulls.update(number, { title, body, base, state })` |

What changes for your code:

- `git.resetBranch` and `git.commit` need `write` and are refused on the repository's default branch with `forbidden`. Work on a branch and open a pull request.
- `git.commit` replaces the four git data calls with one. Each change names its file mode, so an executable file, a symbolic link and a submodule keep what they are.
- A branch that exists, and a branch whose head is not the one you named, is refused with `conflict`.

[Git](/lore/sdk/git/) has an example of each.

## Test without Lore

`npx @re-cinq/lore-sdk fake --seed seed.json` serves every route above from a seed file, and `createTestLore(seed)` is the same fake in-process. A change made through the fake is read back by the matching read. [Testing](/lore/sdk/testing/) lists the seed fields.
