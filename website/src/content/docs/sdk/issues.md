---
title: Issues
description: List, read, file, label, close and comment on the GitHub issues of a repository through Lore, and read who commented.
sidebar:
  order: 7
  label: Issues
---

Lore reads and writes a repository's GitHub issues, so your code needs no GitHub token.

A change made with an API token is made by Lore's GitHub App: GitHub shows the App as its author, and Lore writes an audit row of type `github_write` that names the token, the route and the issue. A change made with a person's session is made as that person.

## List and read

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const { issues } = await repo.issues.list({
  state: "closed",
  labels: "lore-managed,priority:high",
});
const issue = await repo.issues.get(412);

console.log(issues.length, issue.title, issue.body);
```

`state` is `open`, `closed` or `all`, and `open` when you leave it out. The list is read from GitHub by label and state, with no search behind it. `labels` is a comma-separated list, and an issue must carry every one of them.

### Who opened it, and the body of each row

`list` takes `creator`, the GitHub login of the person or bot that opened the issue, beside `state` and `labels`. A plain list leaves out each row's `body` and `author`; `detail: true` adds them to every row, and `get` takes `detail: true` too, which adds the issue's `labels`, its `author` and whether it is a pull request:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const { issues } = await repo.issues.list({
  creator: "acme-factory",
  state: "all",
  detail: true,
});
const issue = await repo.issues.get(412, { detail: true });

console.log(issues[0]?.body, issues[0]?.author, issue.labels, issue.pullRequest);
```

Without `detail` the answers carry no new field, so a service built against an earlier SDK reads the same rows. `author` is `null` when GitHub names no user, and `pullRequest` is `true` for a number that GitHub knows as a pull request.

## Search every repository

`lore.issues.search` finds the issues of every onboarded repository the token may read in one call, by `labels` (every one must be carried), by `creator`, or both. One of the two is required: a call with neither rejects with `bad_request`. `state` is `open`, `closed` or `all`, and `open` when you leave it out.

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

const { issues, failed } = await lore.issues.search({
  labels: ["factory"],
  creator: "acme-factory",
  state: "all",
});

for (const issue of issues) {
  console.log(issue.repo, issue.number, issue.title, issue.author, issue.body);
}
console.log(failed.map(({ repo, reason }) => `${repo}: ${reason}`));
```

Each issue carries its `repo`, `number`, `title`, `state`, `labels`, `url`, `author` and `body`. A repository whose read fails is named in `failed` with the reason, and the issues of the others are still answered.

The search covers the repositories Lore has onboarded and the token may read, and no others. GitHub's own `org:` search covered every repository of the organization, so a repository that is not onboarded is not searched here: onboard it, or read it through `project(repo)`.

## File and edit

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const filed = await repo.issues.create({
  title: "Retry failed webhooks",
  body: "Stripe retries a webhook for 3 days. We drop it after one attempt.",
});

await repo.issues.update(filed.number, { title: "Retry failed Stripe webhooks" });
```

`update` also sets an issue's labels and state. `labels` replaces every label the issue carries, and `state` opens or closes it:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

await repo.issues.update(412, { labels: ["story", "done"], state: "closed" });
```

## Add and remove one label

`addLabels` and `removeLabel` change the labels they name and leave the others alone:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

await repo.issues.addLabels(412, ["ready", "priority:high"]);
await repo.issues.removeLabel(412, "needs review");
```

## Comments

`comments` reads every comment of an issue, oldest first, every page, and leaves none out: a comment by Lore's App or another bot is in the list. Each has its `id`, its `author` (the GitHub `login` and numeric `id`), its `body`, `createdAt` and `updatedAt`. `comment` adds one and answers its `id` and `url`:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const { comments } = await repo.issues.comments(412);
const approval = comments.findLast((comment) => comment.body.trim() === "/approve");

if (approval && (await repo.issues.canWrite(approval.author.login))) {
  const posted = await repo.issues.comment(412, `Approved by @${approval.author.login}.`);

  console.log(posted.id, posted.url);
}
```

A comment your service adds carries the App as its author, so say in the text whose decision it records. The author of a comment you read is the person who wrote it.

## Who can write

`canWrite(login)` answers whether that GitHub login has `write` access or more on the repository, as GitHub says now. Use it before you act on what a person wrote in a comment.

These calls need the `write` scope for a change and `read` for a read, and they reach onboarded repositories only: on any other repository an API token is answered `not_found`. `update` with `labels` or `state`, `list` with `state: "all"`, `addLabels`, `removeLabel`, `comments`, `comment` and `canWrite` need Lore 2.7.0 or later.

An issue with a `priority:*` label is a ticket in the repository's backlog: where the implementation loop is switched on, Lore implements it.
