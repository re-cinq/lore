import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findGatewayKey } from "./gateway-jwks.js";

const BASE = Date.parse("2026-11-26T00:00:00.000Z");

function stub(body: unknown = { keys: [{ kid: "k1" }] }, status = 200) {
  const urls: string[] = [];
  const doFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    urls.push(`${String(input)}|${String(init?.redirect)}`);

    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;

  return { urls, doFetch };
}

describe("gateway JWKS fetcher", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: BASE, toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("normalizes a trailing slash, refuses redirects and shares one concurrent fetch", async () => {
    const { urls, doFetch } = stub();

    await Promise.all([
      findGatewayKey("http://floor.test/", "k1", doFetch),
      findGatewayKey("http://floor.test/", "k1", doFetch),
    ]);

    expect(urls).toEqual(["http://floor.test/.well-known/jwks.json|error"]);
  });

  it("refuses with keys_unavailable on an invalid key set when nothing is held", async () => {
    const { doFetch } = stub({ nope: true });

    await expect(
      findGatewayKey("http://floor.test", "k1", doFetch),
    ).rejects.toThrow("keys_unavailable");
  });

  it("refuses a token with no kid even when the key set holds a key without one", async () => {
    const { doFetch } = stub({ keys: [{ kty: "OKP" }, { kid: "k1" }] });

    await expect(
      findGatewayKey("http://floor.test", undefined, doFetch),
    ).resolves.toBeUndefined();
  });

  it("never answers one floor's lookup with the key set held for another", async () => {
    const urls: string[] = [];
    const doFetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      const keys = String(input).startsWith("http://floor-a.test")
        ? [{ kid: "a1" }]
        : [];

      return new Response(JSON.stringify({ keys }), { status: 200 });
    }) as typeof fetch;

    await findGatewayKey("http://floor-a.test", "a1", doFetch);

    await expect(
      findGatewayKey("http://floor-b.test", "a1", doFetch),
    ).resolves.toBeUndefined();
    expect(urls).toEqual([
      "http://floor-a.test/.well-known/jwks.json",
      "http://floor-b.test/.well-known/jwks.json",
    ]);
  });

  it("refuses with keys_unavailable when the floor does not answer before the deadline", async () => {
    const doFetch = (() => new Promise<Response>(() => {})) as typeof fetch;

    await expect(
      findGatewayKey("http://floor.test", "k1", doFetch, 20),
    ).rejects.toThrow("keys_unavailable");
  });

  it("refuses with keys_unavailable when the floor answers 200 with a body that is not JSON", async () => {
    const doFetch = (async () =>
      new Response("<html>gateway</html>", { status: 200 })) as typeof fetch;

    await expect(
      findGatewayKey("http://floor.test", "k1", doFetch),
    ).rejects.toThrow("keys_unavailable");
  });

  it("keeps the held key set when a refresh answers something that is not a key set", async () => {
    let body: unknown = { keys: [{ kid: "k1" }] };
    const doFetch = (async () =>
      new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;

    await findGatewayKey("http://floor.test", "k1", doFetch);
    body = { keys: "nope" };
    vi.setSystemTime(BASE + 6 * 60_000);
    const duringBadAnswer = await findGatewayKey(
      "http://floor.test",
      "k1",
      doFetch,
    );

    vi.setSystemTime(BASE + 61 * 60_000);

    expect(duringBadAnswer).toEqual({ kid: "k1" });
    await expect(
      findGatewayKey("http://floor.test", "k1", doFetch),
    ).rejects.toThrow("keys_unavailable");
  });

  it("refuses a kid that is not a non-empty string even when the key set holds a key with that id", async () => {
    const { doFetch } = stub({ keys: [{ kid: 1 }, { kid: "" }] });

    await expect(
      findGatewayKey("http://floor.test", 1, doFetch),
    ).resolves.toBeUndefined();
    await expect(
      findGatewayKey("http://floor.test", "", doFetch),
    ).resolves.toBeUndefined();
  });

  it("refuses with keys_unavailable on every lookup while the floor answers a key set whose entries are not keys", async () => {
    const { doFetch } = stub({ keys: [null] });

    await expect(
      findGatewayKey("http://floor.test", "k1", doFetch),
    ).rejects.toThrow("keys_unavailable");
    await expect(
      findGatewayKey("http://floor.test", "k1", doFetch),
    ).rejects.toThrow("keys_unavailable");
  });
});
