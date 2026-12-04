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

The package's only runtime dependency is `zod`. Its contract is generated from `apps/lore-api/openapi.json` by `npm run gen:contract`; see `specs/lore-sdk/spec.md`.
