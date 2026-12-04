---
title: Issues
description: List, read, file and edit the GitHub issues of a repository through Lore.
sidebar:
  order: 7
  label: Issues
---

Lore reads and writes a repository's GitHub issues with its own GitHub App, so your code needs no GitHub token.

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

`state` is `open` or `closed`, and `open` when you leave it out. `labels` is a comma-separated list, and an issue must carry every one of them.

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

An issue with a `priority:*` label is a ticket in the repository's backlog: where the implementation loop is switched on, Lore implements it.
