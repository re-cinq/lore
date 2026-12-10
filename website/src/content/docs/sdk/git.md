---
title: Git
description: Read a repository's files, branches, commits, checks and pull requests through Lore, and create branches, commits and pull requests in it, with no GitHub token.
sidebar:
  order: 8
  label: Git
---

`lore.project("owner/name").git` reads and changes a repository on its git host through Lore, so your code needs no GitHub token. A read needs the `read` scope and a change the `write` scope. Every call on this page needs Lore 2.7.0 or later and reaches onboarded repositories only: on any other repository an API token is answered `not_found`.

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

## Changing a repository

The calls below change the repository and need the `write` scope. Lore's GitHub App makes each change, so the commit, the branch or the pull request carries the App's login (`git.login`), and Lore keeps an audit entry naming the token that asked.

### Branches

`createBranch` makes a branch at a commit. A branch that already exists is refused with `conflict` and left as it is.

`resetBranch` moves a branch to a commit, whatever the branch held before: it is a forced update, and the commits only that branch held are no longer on it. Name the head you expect and the reset is refused with `conflict` when the branch has moved since you read it. The default branch is never reset: the call is refused with `forbidden`.

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const main = await repo.git.branch("main");
const branch = await repo.git.createBranch("feature/retries", main.sha);
const reset = await repo.git.resetBranch("feature/retries", main.sha, {
  expectedSha: branch.sha,
});

console.log(branch.name, reset.sha);
```

### Commits

`commit` writes one commit of several file changes on top of a branch. Each change names a path and its file mode, so an executable file, a symbolic link and a submodule keep what they are:

| Change | Mode | Carries |
| --- | --- | --- |
| a file | `100644` | `text`, or `base64` for bytes |
| an executable file | `100755` | `text` or `base64` |
| a symbolic link | `120000` | `text`, the path the link points at |
| a submodule | `160000` | `sha`, the commit the submodule is at |
| a deletion | none | `delete: true` |

A path the commit does not name stays as it is. The commit is added to the branch without force: when the branch moved while the commit was made, or its head is not the `expectedHeadSha` you named, the call is refused with `conflict` and the branch is unchanged. The default branch takes no commit this way: the call is refused with `forbidden`. One commit takes at most 500 changes.

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const head = await repo.git.branch("feature/retries");
const { sha } = await repo.git.commit("feature/retries", {
  message: "Retry a failed payment three times",
  expectedHeadSha: head.sha,
  changes: [
    { path: "src/retry.ts", mode: "100644", text: "export const RETRIES = 3;\n" },
    { path: "scripts/retry.sh", mode: "100755", text: "#!/bin/sh\nexec node retry.js\n" },
    { path: "docs/retry.md", mode: "120000", text: "../README.md" },
    { path: "vendor/ledger", mode: "160000", sha: "4f9d2c1a7b3e5d6f8a9b0c1d2e3f4a5b6c7d8e9f" },
    { path: "src/legacy-retry.ts", delete: true },
  ],
});

console.log(sha);
```

### Pull requests

`pulls.create` opens a pull request of a branch into `base`, or into the default branch when `base` is left out. `pulls.update` changes its title, body or base, and closes or reopens it with `state`. Both answer the pull request as `pulls.get` reads it.

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const pull = await repo.git.pulls.create({
  branch: "feature/retries",
  title: "Retry a failed payment",
  body: "Retries a failed payment three times before it gives up.",
  draft: true,
  labels: ["payments"],
});
const closed = await repo.git.pulls.update(pull.number, {
  title: "Retry a failed payment three times",
  state: "closed",
});

console.log(pull.url, closed.state);
```
