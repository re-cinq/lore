import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NOTES_HASH } from "./fake/seed.fixtures.js";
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

describe("LoreClient blobs", () => {
  let stub: StubLore;

  beforeAll(async () => {
    stub = await startStubLore();
  });
  afterAll(() => stub.close());

  it("reads a blob of a run by its hash and decodes its base64 into bytes", async () => {
    stub.answer({
      status: 200,
      body: { hash: NOTES_HASH, mime: "image/png", size: 3, base64: "AAH/" },
    });
    const lore = new LoreClient({ url: stub.url, token: TOKEN });

    const blob = await lore.blobs.get(NOTES_HASH, { run: "run-1" });

    expect({ blob, received: stub.received.at(-1) }).toEqual({
      blob: { bytes: new Uint8Array([0, 1, 255]), mime: "image/png" },
      received: {
        method: "GET",
        url: `/api/assembly-runs/run-1/blobs/${NOTES_HASH}/bytes`,
        authorization: `Bearer ${TOKEN}`,
      },
    });
  });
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

    expect(sent).toEqual([
      `GET ${stub.url}/api/floor-runs?limit=2&startItems=true`,
    ]);
  });
});

describe("LoreClient collaborator permission", () => {
  let stub: StubLore;

  beforeAll(async () => {
    stub = await startStubLore();
  });
  afterAll(() => stub.close());

  it("answers true when the permission route says octocat can write", async () => {
    stub.answer({ status: 200, body: { login: "octocat", canWrite: true } });
    const lore = new LoreClient({ url: stub.url, token: TOKEN });

    const canWrite = await lore
      .project("acme/payments")
      .issues.canWrite("octocat");

    expect({ canWrite, received: stub.received.at(-1) }).toEqual({
      canWrite: true,
      received: {
        method: "GET",
        url: "/api/repos/acme/payments/collaborators/octocat/permission",
        authorization: `Bearer ${TOKEN}`,
      },
    });
  });

  it("answers false when the permission route says the login cannot write", async () => {
    stub.answer({ status: 200, body: { login: "ana", canWrite: false } });
    const lore = new LoreClient({ url: stub.url, token: TOKEN });

    expect(await lore.project("acme/payments").issues.canWrite("ana")).toBe(
      false,
    );
  });
});
