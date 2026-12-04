// `@re-cinq/lore-sdk/testing` (specs/lore-sdk FR-026): a LoreClient over a fake Lore in the same process for unit tests, and the fake Lore's server for anything that needs a real address.

import {
  createFakeLore,
  type FakeLore,
  type FakeLoreOptions,
} from "./fake/fake-lore.js";
import type { Seed } from "./fake/seed.js";
import { LoreClient } from "./lore-client.js";

export { DEFAULT_SCOPES, SCOPES, type Scope } from "./fake/fake-lore.js";
export {
  startFakeLore,
  type FakeServerOptions,
  type RunningFakeLore,
} from "./fake/fake-server.js";
export { SeedSchema, type Seed } from "./fake/seed.js";

export type TestLoreOptions = Omit<FakeLoreOptions, "token">;

const TEST_TOKEN = "lore_test_token";

/** A client whose every call is answered by a fake Lore holding `seed`, with no server and no network. */
export function createTestLore(
  seed: Seed = {},
  options: TestLoreOptions = {},
): LoreClient {
  return new LoreClient({
    url: "http://lore.test",
    token: TEST_TOKEN,
    fetch: fetchOf(createFakeLore(seed, { ...options, token: TEST_TOKEN })),
  });
}

function fetchOf(lore: FakeLore): typeof fetch {
  return (input, init = {}) => {
    const { pathname, search } = new URL(String(input));
    const { status, body } = lore.answer({
      method: init.method ?? "GET",
      url: pathname + search,
      authorization:
        new Headers(init.headers).get("authorization") ?? undefined,
      body: init.body ? (JSON.parse(String(init.body)) as unknown) : undefined,
    });

    return Promise.resolve(Response.json(body, { status }));
  };
}
