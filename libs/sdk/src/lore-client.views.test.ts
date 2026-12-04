import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LoreClient } from "./lore-client.js";
import { startStubLore, type StubLore } from "./stub-lore.fixtures.js";
import { VIEW_CASES } from "./view-cases.fixtures.js";

const TOKEN = "lore_tok_views";

describe("LoreClient views", () => {
  let stub: StubLore;

  beforeAll(async () => {
    stub = await startStubLore();
  });
  afterAll(() => stub.close());

  it.each(VIEW_CASES)(
    "sends the route its request and answers its typed body: %s",
    async (_name, call, request, answer) => {
      stub.answer({ status: 200, body: answer });
      const lore = new LoreClient({ url: `${stub.url}/`, token: TOKEN });

      const result = await call(lore);

      expect({ result, received: stub.received.at(-1) }).toEqual({
        result: answer,
        received: {
          ...request,
          body: request.body,
          authorization: `Bearer ${TOKEN}`,
        },
      });
    },
  );
});

describe("LoreClient options", () => {
  let stub: StubLore;

  beforeAll(async () => {
    stub = await startStubLore();
  });
  afterAll(() => stub.close());

  it("sends no Authorization header when the token is empty", async () => {
    stub.answer({ status: 200, body: { runs: [], next_cursor: null } });

    await new LoreClient({ url: stub.url, token: "" }).runs.list();

    expect(stub.received.at(-1)?.authorization).toBeUndefined();
  });

  it("sends every call through the fetch it was given", async () => {
    stub.answer({ status: 200, body: { runs: [], next_cursor: null } });
    const sent: string[] = [];
    const recording: typeof fetch = (input, init) => {
      sent.push(`${init?.method} ${String(input)}`);

      return fetch(input, { ...init, signal: AbortSignal.timeout(5000) });
    };

    await new LoreClient({
      url: stub.url,
      token: TOKEN,
      fetch: recording,
    }).runs.list({ limit: 2 });

    expect(sent).toEqual([`GET ${stub.url}/api/floor-runs?limit=2`]);
  });
});
