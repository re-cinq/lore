# @re-cinq/lore-sdk

A typed client for the Lore API. Every argument and answer is a type generated from lore-api's OpenAPI document, and every answer is checked against its schema before a method returns it.

```ts
import { LoreClient, LoreError } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv(); // LORE_API_URL, LORE_TOKEN
const repo = lore.project("acme/payments");

const { loops } = await repo.loops.list();
const context = await repo.context.build({ query: "how do we retry webhooks?" });
await lore.memory.write({ key: "gotchas/webhooks", value: "Dedupe on event id." });
```

A method resolves to the route's answer or rejects with one `LoreError`, whose `code` says what went wrong (`unauthorized`, `insufficient_scope`, `not_found`, `rate_limited` with `retryAfterSeconds`, `no_floor`, `unreachable`, `bad_response`, `context_builder_off`, ...). The client never retries by itself.

## A fake Lore for local work

`npx @re-cinq/lore-sdk fake [--seed <file>] [--port <n>] [--scope <scope>]...` starts a fake Lore on `127.0.0.1` and prints the two variables a station needs:

```
lore-sdk: fake Lore at http://127.0.0.1:41873
  export LORE_API_URL=http://127.0.0.1:41873
  export LORE_TOKEN=lore_fake_…
```

It serves every route the client calls from a JSON seed held in memory, checks the token and its scopes as lore-api does (`read` and `write` unless `--scope` names others; switching a loop needs `admin`), and answers 501 for a route it does not serve. Each start mints a new token. Its answers are checked against the same contract the client validates, so it cannot answer what lore-api would not. What it does with a write is its own, simpler than Lore's: a ticket or memory search matches words, and a started line is a queued run nothing works on.

```json
{
  "repos": {
    "acme/payments": {
      "context": "Stripe retries a webhook for 3 days.",
      "loops": { "review": { "enabled": true } },
      "issues": [{ "number": 412, "title": "Retry webhooks" }]
    }
  },
  "memories": [{ "key": "gotchas/webhooks", "value": "Dedupe on event id." }],
  "runs": [{ "id": "run-1", "line": "implementation-loop", "repo": "acme/payments" }]
}
```

An invalid seed stops the start with exit 1, naming the first path that does not fit. In a unit test, `createTestLore(seed)` from `@re-cinq/lore-sdk/testing` gives a `LoreClient` over the same fake in the same process, with no server:

```ts
import { createTestLore } from "@re-cinq/lore-sdk/testing";

const lore = createTestLore({ repos: { "acme/payments": {} } });
await lore.project("acme/payments").issues.create({ title: "Retry webhooks", body: "" });
```

The package's only runtime dependency is `zod`. Its contract is generated from `apps/lore-api/openapi.json` by `npm run gen:contract`; see `specs/lore-sdk/spec.md`.
