import { connect } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { LoreClient } from "../lore-client.js";
import { startFakeLore, type RunningFakeLore } from "./fake-server.js";
import { ACME } from "./seed.fixtures.js";

const running: RunningFakeLore[] = [];

async function started(options: Parameters<typeof startFakeLore>[0] = {}) {
  const lore = await startFakeLore({ seed: ACME, ...options });

  running.push(lore);

  return lore;
}

const raw = (url: string, init: RequestInit = {}) =>
  fetch(url, { ...init, signal: AbortSignal.timeout(5000) }).then(
    async (answer) => ({ status: answer.status, body: await answer.json() }),
  );

const refusalOf = (call: Promise<unknown>) =>
  call.then(
    () => "answered",
    ({ code, status }: Record<string, unknown>) => ({ code, status }),
  );

describe("the fake Lore's server", () => {
  afterEach(async () => {
    await Promise.all(running.splice(0).map((lore) => lore.close()));
  });

  it("answers a LoreClient on 127.0.0.1 with the seeded issue 412, and files #414 through it", async () => {
    const { url, token } = await started();
    const { issues } = new LoreClient({ url, token }).project("acme/payments");
    const filed = await issues.create({ title: "Over HTTP", body: "" });

    expect({
      host: new URL(url).hostname,
      open: (await issues.list()).issues.map(({ number }) => number),
      filed: filed.number,
    }).toEqual({ host: "127.0.0.1", open: [412, 414], filed: 414 });
  });

  it("refuses a read-scoped token an issue create with insufficient_scope, as lore-api does", async () => {
    const { url, token } = await started({ scopes: ["read"] });
    const { issues } = new LoreClient({ url, token }).project("acme/payments");

    expect(
      await refusalOf(issues.create({ title: "Not filed", body: "" })),
    ).toEqual({ code: "insufficient_scope", status: 403 });
  });

  it("mints a new token at each start and refuses the earlier start's token with unauthorized", async () => {
    const first = await started();
    const second = await started();
    const stale = new LoreClient({ url: second.url, token: first.token });

    expect({
      differ: first.token !== second.token,
      shape: /^lore_fake_[0-9a-f]{36}$/.test(second.token),
      stale: await refusalOf(stale.runs.list()),
    }).toEqual({
      differ: true,
      shape: true,
      stale: { code: "unauthorized", status: 401 },
    });
  });

  it("starts with an empty seed on the port it is given, 501 for a route it does not serve", async () => {
    const probe = await startFakeLore();
    const { port } = new URL(probe.url);

    await probe.close();
    running.push(await startFakeLore({ port: Number(port) }));

    expect(await raw(`http://127.0.0.1:${port}/api/tokens`)).toEqual({
      status: 501,
      body: { error: "the fake Lore does not serve GET /api/tokens" },
    });
  });

  it("answers 400 for a body that is not JSON", async () => {
    const { url, token } = await started();

    expect(
      await raw(`${url}/api/episode`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: "{not json",
      }),
    ).toEqual({
      status: 400,
      body: { error: "the request body is not JSON" },
    });
  });

  it("answers 400 for a body that is not JSON before it reads the token", async () => {
    const { url } = await started();

    expect(
      await raw(`${url}/api/episode`, { method: "POST", body: "{not json" }),
    ).toEqual({
      status: 400,
      body: { error: "the request body is not JSON" },
    });
  });

  it("keeps answering after a request is cut off in the middle of its body", async () => {
    const { url, token } = await started();
    const { port } = new URL(url);

    await new Promise<void>((resolve) => {
      const socket = connect(Number(port), "127.0.0.1", () => {
        socket.write(
          "POST /api/episode HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n{",
          () => socket.destroy(),
        );
      });

      socket.on("close", () => resolve());
    });

    expect(
      (await new LoreClient({ url, token }).runs.list()).runs.map(
        ({ id }) => id,
      ),
    ).toEqual(["run-1", "run-2"]);
  });

  it("rejects a start on a port already taken", async () => {
    const { url } = await started();

    await expect(
      startFakeLore({ port: Number(new URL(url).port) }),
    ).rejects.toMatchObject({ code: "EADDRINUSE" });
  });
});
