import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { openAiKeyAuth } from "./openai-key-auth.js";

const servers: Server[] = [];

async function listening(
  answer: (url: string | undefined) => [number, Record<string, string>],
  hits: string[],
): Promise<string> {
  const server = createServer((req, res) => {
    hits.push(String(req.url));
    const [status, headers] = answer(req.url);

    res.writeHead(status, headers).end("{}");
  });

  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));

  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(() => {
  servers.splice(0).forEach((server) => server.close());
});

describe("openAiKeyAuth", () => {
  it("sends the key as Authorization Bearer when no header or a blank one is named", () => {
    expect([openAiKeyAuth("k1"), openAiKeyAuth("k1", "  ")]).toEqual([
      { headers: { Authorization: "Bearer k1" }, redirect: "follow" },
      { headers: { Authorization: "Bearer k1" }, redirect: "follow" },
    ]);
  });

  it("sends the raw key in x-api-key and no Authorization when the header named is x-api-key", () => {
    expect(openAiKeyAuth("k1", " x-api-key ")).toEqual({
      headers: { "x-api-key": "k1" },
      redirect: "error",
    });
  });

  it("sends the raw key in Ocp-Apim-Subscription-Key, as named, when that is the header named", () => {
    expect(openAiKeyAuth("k1", "Ocp-Apim-Subscription-Key")).toEqual({
      headers: { "Ocp-Apim-Subscription-Key": "k1" },
      redirect: "error",
    });
  });

  it("refuses a redirect to another host while the key is in its own header, so that host receives nothing", async () => {
    const elsewhereHits: string[] = [];
    const elsewhere = await listening(() => [200, {}], elsewhereHits);
    const gateway = await listening(
      () => [307, { location: `${elsewhere}/models` }],
      [],
    );
    const auth = openAiKeyAuth("k1", "x-api-key");

    const failure = await fetch(`${gateway}/models`, {
      ...auth,
      signal: AbortSignal.timeout(5_000),
    }).catch((error: unknown) => error);

    expect(failure).toMatchObject({
      cause: { message: "unexpected redirect" },
    });
    expect(elsewhereHits).toEqual([]);
  });
});
