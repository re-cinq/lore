---
title: Tasks and runs
description: List a repository's tasks, read the runs of your assembly lines with their stations and logs, and start a line.
sidebar:
  order: 4
  label: Tasks and runs
---

## A repository's tasks

`tasks.recent` lists the newest tasks of a repository, 5 in this example:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const { tasks } = await repo.tasks.recent(5);

for (const task of tasks) {
  console.log(task.id, task.task_type, task.status, task.pr_url);
}
```

The SDK creates no task. Code is implemented from a ticket in the repository's backlog; see [Loops](/lore/sdk/loops/).

## Runs

A run is one walk of an assembly line. `runs.list` reads a page of them, for every repository or for one:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

const page = await lore.runs.list({ repo: "acme/payments", limit: 20 });

console.log(page.runs.length, page.next_cursor);
```

`runs.get` reads one run with the stations it visited, and `runs.nodeLogs` the log of one of them:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

const run = await lore.runs.get("0b9f6c1e-run");
const log = await lore.runs.nodeLogs("0b9f6c1e-run", "tdd-round");

console.log(run.line.status, run.nodes.length, log.logs);
```

## Start a line

`lines.start` starts one of your own lines for a GitHub issue. Lore takes the issue's author as the person who started the run.

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

const started = await lore.lines.start("request-intake", {
  repo: "github.com/acme/payments",
  startItems: {
    issue_url: {
      kind: "value",
      ref: "https://github.com/acme/payments/issues/412",
      by: "acme-stations",
    },
  },
});

console.log(started.run.id, started.joined);
```

This call is for a station service inside the cluster. It takes the line-start token of your install as its token, not a scoped one, and it must be switched on first: [Start a line from your service](/lore/station-services/start-a-line/).
