import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClaimResult } from "@re-cinq/lore-shared/lib/pairing-client.js";
import { createSessionManager } from "./session-manager.js";
import type { SessionStore } from "./session-store.js";

const API = "https://lore.example";

describe("createSessionManager", () => {
  afterEach(() => vi.useRealTimers());

  it("returns the code at once, then stores the session and unsets the global git token when the pairing is claimed", async () => {
    vi.useFakeTimers();
    const { manager, saved, unsetGitToken, createPairing } = setup([
      { status: "pending" },
      { status: "claimed" },
    ]);

    const first = await manager.signIn();
    const second = await manager.signIn();

    expect({
      firstHasCode: first.includes("ABCD2345"),
      second,
      pairingsCreated: createPairing.mock.calls.length,
      stateBeforeClaim: await manager.state(),
    }).toEqual({
      firstHasCode: true,
      second: first,
      pairingsCreated: 1,
      stateBeforeClaim: { mode: "sign-in-required" },
    });

    await vi.advanceTimersByTimeAsync(4_100);

    expect({
      savedToken: saved.get(API),
      unsetCalls: unsetGitToken.mock.calls.length,
      stateAfterClaim: await manager.state(),
    }).toEqual({
      savedToken: "sess",
      unsetCalls: 1,
      stateAfterClaim: { mode: "session", token: "sess" },
    });
  });
});

function setup(claims: Array<{ status: "pending" | "claimed" | "refused" }>) {
  const saved = new Map<string, string>();
  const store: SessionStore = {
    get: async (url) => saved.get(url) ?? null,
    set: async (url, token) => void saved.set(url, token),
    clear: async (url) => void saved.delete(url),
  };
  const unsetGitToken = vi.fn(async () => undefined);
  const createPairing = vi.fn(async () => ({
    code: "ABCD2345",
    secret: "s",
    expires_at: new Date(Date.now() + 600_000),
    pair_url: null,
  }));
  const claimPairing = vi.fn(async (): Promise<ClaimResult> => {
    const next = claims.shift() ?? { status: "pending" as const };

    return next.status === "claimed"
      ? { status: "claimed", token: "sess" }
      : { status: next.status };
  });
  const manager = createSessionManager({
    apiUrl: () => API,
    store,
    unsetGitToken,
    client: {
      pairingAvailable: async () => true,
      createPairing,
      claimPairing,
      whoAmI: async () => ({ status: "ok", login: "alice" }) as const,
      endSession: async () => true,
    },
  });

  return { manager, saved, unsetGitToken, createPairing };
}
