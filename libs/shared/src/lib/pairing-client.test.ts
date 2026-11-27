import { enforceTrue } from "./enforce.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  claimPairing,
  createPairing,
  endSession,
  pairingAvailable,
  pairPageUrl,
  whoAmI,
} from "./pairing-client.js";

type Call = { url: string; init: RequestInit | undefined };

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

afterEach(() => vi.unstubAllGlobals());

describe("pairing client", () => {
  it("speaks the pairing routes: availability, create, claim states, whoami, logout and the pair link", async () => {
    const pairing = {
      code: "ABCD2345",
      secret: "s3cret",
      expires_at: "2030-01-01T00:00:00.000Z",
      pair_url: null,
    };
    const calls = stubFetch([
      json(200, { available: true }),
      json(404, {}),
      new Error("ECONNREFUSED"),
      json(200, { available: false }),
      json(201, pairing),
      json(404, {}),
      new Error("offline"),
      json(200, { token: "lore_abc" }),
      json(401, {}),
      json(200, { login: "alice" }),
      json(401, {}),
      json(200, { ok: true }),
      new Error("down"),
    ]);

    const outcomes = {
      on: await pairingAvailable("http://api/"),
      on404: await pairingAvailable("http://api"),
      unreachable: await pairingAvailable("http://api"),
      off: await pairingAvailable("http://api"),
      created: await createPairing("http://api", "mcp-server"),
      pending: await claimPairing("http://api", "s3cret"),
      pendingOnError: await claimPairing("http://api", "s3cret"),
      claimed: await claimPairing("http://api", "s3cret"),
      refused: await claimPairing("http://api", "s3cret"),
      me: await whoAmI("http://api", "lore_abc"),
      meExpired: await whoAmI("http://api", "lore_abc"),
      logout: await endSession("http://api", "lore_abc"),
      logoutDown: await endSession("http://api", "lore_abc"),
    };

    expect(outcomes).toEqual({
      on: true,
      on404: false,
      unreachable: null,
      off: false,
      created: { ...pairing, expires_at: new Date(pairing.expires_at) },
      pending: { status: "pending" },
      pendingOnError: { status: "pending" },
      claimed: { status: "claimed", token: "lore_abc" },
      refused: { status: "refused" },
      me: { status: "ok", login: "alice" },
      meExpired: { status: "unauthorized" },
      logout: true,
      logoutDown: false,
    });
    expect(summarizeWireAndUrls(calls, pairing)).toEqual({
      availableUrl: "http://api/api/auth/pairings/available",
      availableAuth: null,
      createBody: JSON.stringify({ client_kind: "mcp-server" }),
      claimBody: JSON.stringify({ secret: "s3cret" }),
      whoAmIAuth: "Bearer lore_abc",
      logoutUrl: "http://api/api/auth/logout",
      fallbackPairUrl: "http://api/auth/pair?code=ABCD2345",
      explicitPairUrl: "https://ui/auth/pair?code=ABCD2345",
    });
  });

  it("refuses a claim answer that carries no session token, and a whoami that is neither 200 nor 401", async () => {
    stubFetch([
      json(200, {}),
      json(200, { token: 42 }),
      json(500, { error: "boom" }),
    ]);

    const missing = await claimPairing("http://api", "s3cret");
    const wrongType = await claimPairing("http://api", "s3cret");

    expect({ missing, wrongType }).toEqual({
      missing: { status: "pending" },
      wrongType: { status: "pending" },
    });
    await expect(whoAmI("http://api", "lore_abc")).rejects.toThrow(/HTTP 500/);
  });

  it("rejects a pairing answer that is an error or lacks its code, secret or expiry", async () => {
    stubFetch([
      json(400, { error: "bad body" }),
      json(201, { code: "ABCD2345", expires_at: "2030-01-01T00:00:00.000Z" }),
      json(201, {
        code: 7,
        secret: "s",
        expires_at: "2030-01-01T00:00:00.000Z",
      }),
    ]);

    await expect(createPairing("http://api", "mcp-server")).rejects.toThrow(
      /HTTP 400/,
    );
    await expect(createPairing("http://api", "mcp-server")).rejects.toThrow(
      /unexpected answer/,
    );
    await expect(createPairing("http://api", "mcp-server")).rejects.toThrow(
      /unexpected answer/,
    );
  });
});

function stubFetch(answers: Array<Response | Error>): Call[] {
  const calls: Call[] = [];

  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const next = answers.shift();

    enforceTrue(next !== undefined, Error, "no answer queued");

    if (next instanceof Error) {
      throw next;
    }

    return next;
  });

  return calls;
}

function summarizeWireAndUrls(
  calls: Call[],
  pairing: { code: string; pair_url: string | null },
) {
  return {
    availableUrl: callAt(calls, 0).url,
    availableAuth: authHeader(callAt(calls, 0)),
    createBody: callAt(calls, 4).init?.body,
    claimBody: callAt(calls, 7).init?.body,
    whoAmIAuth: authHeader(callAt(calls, 9)),
    logoutUrl: callAt(calls, 11).url,
    fallbackPairUrl: pairPageUrl("http://api/", pairing),
    explicitPairUrl: pairPageUrl("http://api", {
      ...pairing,
      pair_url: "https://ui/auth/pair?code=ABCD2345",
    }),
  };
}

function authHeader(call: Call): string | null {
  return new Headers(call.init?.headers).get("authorization");
}

function callAt(calls: Call[], index: number): Call {
  const entry = calls[index];

  enforceTrue(entry !== undefined, Error, `missing call ${index}`);

  return entry;
}
