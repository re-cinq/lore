---
title: Git
description: Read a repository's default branch, files, branches, commits, checks and pull requests through Lore, with no GitHub token.
sidebar:
  order: 8
  label: Git
---

`lore.project("owner/name").git` reads a repository on its git host through Lore, so your code needs no GitHub token. Every call on this page needs the `read` scope and Lore 2.7.0 or later, and reaches onboarded repositories only: on any other repository an API token is answered `not_found`.

## The repository

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();
const repo = lore.project("acme/payments");

const { defaultBranch, visibility } = await repo.git.repository();
const login = await repo.git.login();

console.log(defaultBranch, visibility, login);
```

`visibility` is `public`, `private` or `internal`. `login` is the GitHub login the changes Lore makes carry, which is the login of Lore's GitHub App, or `null` when Lore has no GitHub credential.

`projects.organisation` lists every repository Lore's GitHub App is installed on, with its visibility and whether Lore has onboarded it. It is the only call that names a repository Lore has not onboarded, and it opens nothing in one:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

const { repositories } = await lore.projects.organisation();
const notYet = repositories.filter((repository) => !repository.onboarded);

console.log(notYet.map((repository) => repository.fullName));
```

## Files and branches

`file` reads a file's text at a ref: a branch, a tag or a commit. Without `ref` it reads the default branch, and the answer says which ref it read. A path that is no file there rejects with `not_found`. `branch` answers a branch's head commit:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const head = await repo.git.branch("feature/retries");
const manifest = await repo.git.file("package.json", { ref: head.sha });

console.log(head.sha, JSON.parse(manifest.text).version);
```

## Commits

`compare` says how far `head` is ahead of and behind `base`, and which files differ. `commits` lists the newest commits of a ref, newest first, 20 unless `limit` says otherwise and 100 at most. `commitFiles` and `pullFiles` list the files a commit or a pull request changed:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const { ahead, behind, files } = await repo.git.compare("main", "feature/retries");
const { commits } = await repo.git.commits({ ref: "feature/retries", limit: 5 });
const changed = await repo.git.commitFiles(commits[0].sha);
const inPull = await repo.git.pullFiles(418);

console.log(ahead, behind, files.length, changed.files.length, inPull.files.length);
```

## Checks

`checks` answers what CI said about a commit, as GitHub has it: the check runs and the commit statuses, as two lists. A check run's `conclusion` is `null` while it runs:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const { checkRuns, statuses } = await repo.git.checks("9f2c1e7");
const failed = checkRuns.filter((run) => run.conclusion === "failure");
const red = statuses.filter((status) => status.state === "failure");

console.log(failed.map((run) => run.name), red.map((status) => status.context));
```

## Pull requests

`pulls.openForHead` answers the open pull request of a head branch, and `pulls.lastClosedForHead` the one closed most recently, merged or not. Each answers `null` when there is none. `pulls.get` reads one by number:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const open = await repo.git.pulls.openForHead("feature/retries");
const closed = await repo.git.pulls.lastClosedForHead("feature/retries");
const pull = await repo.git.pulls.get(418);

console.log(open?.number, closed?.closedAt, pull.state, pull.mergedAt);
```

A pull request's `state` is `open`, `closed` or `merged`.
