---
title: Memory and episodes
description: Write a memory under a key, search memories and facts, and hand Lore raw text to extract facts from.
sidebar:
  order: 3
  label: Memory and episodes
---

Memory belongs to the organization, so these views are on the client and not on a repository.

## Write a memory

A memory is a value under a key. Writing a key that exists stores a new version of it.

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

await lore.memory.write({
  key: "gotchas/payments/webhook-retries",
  value: "Stripe retries a webhook for 3 days. Dedupe on the event id.",
});
```

## Search memories and facts

`memory.search` answers the memories and facts nearest to a question, each with its score:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

const hits = await lore.memory.search({ query: "webhook retries", limit: 5 });

for (const hit of hits) {
  console.log(hit.score, hit.key, hit.value);
}
```

Both calls need the `write` scope, because they share one route.

## Write an episode

An episode is raw text: a conversation, a review, an observation. Lore stores it and extracts its facts by itself.

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

await lore.episodes.write({
  content: "The deploy of 4 December was rolled back: migration 0042 locked the orders table.",
  source: "acme-deploy-bot",
});
```

Lore removes API keys, tokens and connection strings from what it stores. Do not rely on that for text you would not want the whole organization to read.
