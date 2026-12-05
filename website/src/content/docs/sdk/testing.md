---
title: Test without a Lore
description: Unit-test code that calls the SDK against a fake Lore in the same process, or start the fake as a server on your machine.
sidebar:
  order: 10
  label: Test without a Lore
---

The package holds a fake Lore. It serves every route the client calls from a seed held in memory, checks the token and its scopes as lore-api does, and its answers are checked against the same contract the client validates.

## In a unit test

`createTestLore` gives a client whose calls are answered by the fake in the same process, with no server and no network:

```ts
import { createTestLore } from "@re-cinq/lore-sdk/testing";

const lore = createTestLore({
  repos: {
    "acme/payments": {
      issues: [{ number: 412, title: "Retry webhooks" }],
    },
  },
});
const repo = lore.project("acme/payments");

const filed = await repo.issues.create({ title: "Dedupe on event id", body: "" });
const { issues } = await repo.issues.list();

console.log(filed.number, issues.length);
```

Two clients share nothing. To test how your code takes a refusal, give the client fewer scopes:

```ts
import { LoreError } from "@re-cinq/lore-sdk";
import { createTestLore } from "@re-cinq/lore-sdk/testing";

const lore = createTestLore({ repos: { "acme/payments": {} } }, { scopes: ["read"] });

const refusal = await lore
  .project("acme/payments")
  .issues.create({ title: "Retry webhooks", body: "" })
  .catch((error: unknown) => error);

console.log(refusal instanceof LoreError && refusal.code);
```

## As a server

The same fake runs as a server on `127.0.0.1`, for a process that reads `LORE_API_URL` and `LORE_TOKEN`:

```bash
npx @re-cinq/lore-sdk fake --seed seed.json
```

```text
lore-sdk: fake Lore at http://127.0.0.1:41873
  export LORE_API_URL=http://127.0.0.1:41873
  export LORE_TOKEN=lore_fake_…
```

Its token carries `read` and `write` unless `--scope` names others, and each start makes a new token. `--port` picks the port.

## What the fake does not do

What the fake does with a write is its own and simpler than Lore's. A ticket, memory or knowledge search matches words, and a knowledge search answers the items the seed lists under the repository's `knowledge` (a `kind`, a `key` and a `content` each); a repository seeded with none answers `not_set_up`. A started line is a queued run that nothing works on. The context builder answers the block the seed holds for the repository. The repository list answers the seed's `repos` in their order, each with the `team` the seed names for it, onboarded when the fake started.
