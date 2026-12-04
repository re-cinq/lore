---
title: Plans and tickets
description: List a repository's plans, approve one, and search its tickets for work that is already filed.
sidebar:
  order: 6
  label: Plans and tickets
---

## Plans

A plan is how a feature is written down before it is built. `plans.list` reads the plans of a repository:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const { plans } = await repo.plans.list();

for (const plan of plans) {
  console.log(plan.id, plan.title, plan.status);
}
```

`plans.approve` approves a plan in the name of a person. Approving is what lets Lore file the plan's tickets, so name the person who really decided.

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const plan = await repo.plans.approve("plan-1", { approvedBy: "ana" });

console.log(plan.status);
```

A plan that is already approved, or that was replaced by another, is refused with the code `conflict`.

## Search the tickets

`tickets.search` finds the tickets of a repository nearest to a question. Use it before filing an issue, to see whether the work is already filed.

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const { tickets } = await repo.tickets.search({
  query: "retry webhooks",
  state: "all",
});

for (const ticket of tickets) {
  console.log(ticket.number, ticket.title, ticket.score);
}
```
