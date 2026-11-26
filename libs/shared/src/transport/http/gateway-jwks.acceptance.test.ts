import { enforceTrue } from "../../lib/enforce.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const BASE_NOW_MS = Date.parse("2026-11-26T00:00:00.000Z");
const FLOOR_URL = "http://floor.internal:8080";

const JWK_ONE = {
  kty: "OKP",
  crv: "Ed25519",
  x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
  kid: "k1",
};

const JWK_TWO = {
  kty: "OKP",
  crv: "Ed25519",
  x: "22qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
  kid: "k2",
};

describe("gateway JWKS key-set fetcher", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: BASE_NOW_MS, toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("fetches the key set from FLOOR_API_URL/.well-known/jwks.json and keeps it for five minutes before refreshing", async () => {
    const findGatewayKey = await loadFindGatewayKey();
    const jwksFetch = createFloorJwksFetch([JWK_ONE]);

    const initialKid = await lookupOutcome(
      findGatewayKey(FLOOR_URL, "k1", jwksFetch.fetch),
    );

    vi.setSystemTime(BASE_NOW_MS + 299_000);
    const withinTtlKid = await lookupOutcome(
      findGatewayKey(FLOOR_URL, "k1", jwksFetch.fetch),
    );
    const fetchesWithinTtl = jwksFetch.urls.length;

    vi.setSystemTime(BASE_NOW_MS + 301_000);
    const afterTtlKid = await lookupOutcome(
      findGatewayKey(FLOOR_URL, "k1", jwksFetch.fetch),
    );

    expect({
      initialKid,
      withinTtlKid,
      fetchesWithinTtl,
      afterTtlKid,
      fetchesAfterTtl: jwksFetch.urls.length,
      fetchedUrls: jwksFetch.urls,
    }).toEqual({
      initialKid: "k1",
      withinTtlKid: "k1",
      fetchesWithinTtl: 1,
      afterTtlKid: "k1",
      fetchesAfterTtl: 2,
      fetchedUrls: [
        "http://floor.internal:8080/.well-known/jwks.json",
        "http://floor.internal:8080/.well-known/jwks.json",
      ],
    });
  });

  it("refetches on an unknown kid at most once per minute before refusing", async () => {
    const findGatewayKey = await loadFindGatewayKey();
    const jwksFetch = createFloorJwksFetch([JWK_ONE]);
    const initial = await lookupAt(findGatewayKey, jwksFetch, 0, "k1");

    jwksFetch.setKeys([JWK_ONE, JWK_TWO]);

    expect({
      initial,
      cachedHit: await lookupAt(findGatewayKey, jwksFetch, 20_000, "k1"),
      throttledAdd: await lookupAt(findGatewayKey, jwksFetch, 20_000, "k2"),
      refreshedAdd: await lookupAt(findGatewayKey, jwksFetch, 61_000, "k2"),
      throttledSecond: await lookupAt(findGatewayKey, jwksFetch, 80_000, "k3"),
      refreshedStillAbsent: await lookupAt(
        findGatewayKey,
        jwksFetch,
        122_000,
        "k3",
      ),
      throttledThird: await lookupAt(findGatewayKey, jwksFetch, 140_000, "k3"),
    }).toEqual({
      initial: { outcome: "k1", fetches: 1 },
      cachedHit: { outcome: "k1", fetches: 1 },
      throttledAdd: { outcome: "none", fetches: 1 },
      refreshedAdd: { outcome: "k2", fetches: 2 },
      throttledSecond: { outcome: "none", fetches: 2 },
      refreshedStillAbsent: { outcome: "none", fetches: 3 },
      throttledThird: { outcome: "none", fetches: 3 },
    });
  });

  it("keeps verifying with the held key set for up to one hour while the floor is unreachable and then fails with keys_unavailable", async () => {
    const findGatewayKey = await loadFindGatewayKey();
    const coldOutageFetch = createFloorJwksFetch([JWK_ONE]);

    coldOutageFetch.setMode("server-error");
    expect(
      await lookupOutcome(
        findGatewayKey(FLOOR_URL, "k1", coldOutageFetch.fetch),
      ),
    ).toBe("keys_unavailable");

    const jwksFetch = createFloorJwksFetch([JWK_ONE]);

    expect({
      initial: await lookupWithMode(findGatewayKey, jwksFetch, 0, "ok"),
      duringServerOutage: await lookupWithMode(
        findGatewayKey,
        jwksFetch,
        6 * 60_000,
        "server-error",
      ),
      beforeOneHour: await lookupWithMode(
        findGatewayKey,
        jwksFetch,
        59 * 60_000,
        "network-error",
      ),
      afterOneHour: await lookupWithMode(
        findGatewayKey,
        jwksFetch,
        61 * 60_000,
        "network-error",
      ),
      recovered: await lookupWithMode(
        findGatewayKey,
        jwksFetch,
        62 * 60_000,
        "ok",
      ),
    }).toEqual({
      initial: "k1",
      duringServerOutage: "k1",
      beforeOneHour: "k1",
      afterOneHour: "keys_unavailable",
      recovered: "k1",
    });
  });

  it("drops a removed key from verification within six minutes without restarting", async () => {
    const findGatewayKey = await loadFindGatewayKey();
    const jwksFetch = createFloorJwksFetch([JWK_ONE, JWK_TWO]);

    const initialFirst = await lookupOutcome(
      findGatewayKey(FLOOR_URL, "k1", jwksFetch.fetch),
    );
    const initialSecond = await lookupOutcome(
      findGatewayKey(FLOOR_URL, "k2", jwksFetch.fetch),
    );

    jwksFetch.setKeys([JWK_TWO]);
    vi.setSystemTime(BASE_NOW_MS + 5 * 60_000 + 30_000);

    const removedKey = await lookupOutcome(
      findGatewayKey(FLOOR_URL, "k1", jwksFetch.fetch),
    );
    const retainedKey = await lookupOutcome(
      findGatewayKey(FLOOR_URL, "k2", jwksFetch.fetch),
    );

    expect({
      initialFirst,
      initialSecond,
      removedKey,
      retainedKey,
    }).toEqual({
      initialFirst: "k1",
      initialSecond: "k2",
      removedKey: "none",
      retainedKey: "k2",
    });
  });
});

async function loadFindGatewayKey(): Promise<
  (
    floorApiUrl: string,
    kid: unknown,
    doFetch?: typeof fetch,
  ) => Promise<{ kid?: string } | undefined>
> {
  const gatewayJwks = await import("./gateway-jwks.js");

  return gatewayJwks.findGatewayKey;
}

async function lookupAt(
  findGatewayKey: Awaited<ReturnType<typeof loadFindGatewayKey>>,
  jwksFetch: ReturnType<typeof createFloorJwksFetch>,
  offsetMs: number,
  kid: string,
): Promise<{ outcome: string; fetches: number }> {
  vi.setSystemTime(BASE_NOW_MS + offsetMs);
  const outcome = await lookupOutcome(
    findGatewayKey(FLOOR_URL, kid, jwksFetch.fetch),
  );

  return { outcome, fetches: jwksFetch.urls.length };
}

async function lookupWithMode(
  findGatewayKey: Awaited<ReturnType<typeof loadFindGatewayKey>>,
  jwksFetch: ReturnType<typeof createFloorJwksFetch>,
  offsetMs: number,
  mode: FloorMode,
): Promise<string> {
  jwksFetch.setMode(mode);
  vi.setSystemTime(BASE_NOW_MS + offsetMs);

  return lookupOutcome(findGatewayKey(FLOOR_URL, "k1", jwksFetch.fetch));
}

function lookupOutcome(
  pending: Promise<{ kid?: string } | undefined>,
): Promise<string> {
  return pending.then(
    (jwk) => jwk?.kid ?? "none",
    (err: unknown) => {
      if (err instanceof Error && err.message.includes("keys_unavailable")) {
        return "keys_unavailable";
      }

      return err instanceof Error ? err.message : String(err);
    },
  );
}

type FloorMode = "ok" | "server-error" | "network-error";

interface FloorJwksStub {
  urls: string[];
  fetch: typeof fetch;
  setKeys: (keys: (typeof JWK_ONE)[]) => void;
  setMode: (mode: FloorMode) => void;
}

function createFloorJwksFetch(initialKeys: (typeof JWK_ONE)[]): FloorJwksStub {
  const urls: string[] = [];
  let keys = [...initialKeys];
  let mode: FloorMode = "ok";

  const doFetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();

    if (new URL(url).pathname !== "/.well-known/jwks.json") {
      return new Response("not found", { status: 404 });
    }
    urls.push(url);

    enforceTrue(mode !== "network-error", Error, "ECONNREFUSED");

    if (mode === "server-error") {
      return new Response("service unavailable", { status: 503 });
    }

    return new Response(JSON.stringify({ keys }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  return {
    urls,
    fetch: doFetch,
    setKeys(nextKeys) {
      keys = [...nextKeys];
    },
    setMode(nextMode) {
      mode = nextMode;
    },
  };
}
