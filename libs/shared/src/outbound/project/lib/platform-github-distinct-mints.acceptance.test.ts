import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MINT_QUEUE_LIMIT,
  MINT_WAIT_LIMIT_MS,
  PlatformGitHub,
} from "./platform-github.js";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_KEY = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();

const APP_ENV: NodeJS.ProcessEnv = {
  GITHUB_APP_ID: "12345",
  GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY,
  GITHUB_APP_INSTALLATION_ID: "99999999",
};

const WRITE_PERMISSIONS = {
  contents: "write",
  pull_requests: "write",
  issues: "write",
  workflows: "write",
  metadata: "read",
};

describe("PlatformGitHub distinct installation token minting", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("mints a distinct token and makes a separate GitHub request for every overlapping request on the same repository and permissions", async () => {
    let mintRequests = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        const method = resolveMethod(input, init);

        if (
          method === "POST" &&
          url.endsWith("/app/installations/99999999/access_tokens")
        ) {
          await new Promise((resolve) => setTimeout(resolve, 25));
          mintRequests += 1;

          return jsonResponse(201, {
            token: `ghs_mint_${mintRequests}`,
            expires_at: "2099-01-01T00:00:00Z",
          });
        }

        return jsonResponse(404, { message: "Not Found" });
      }),
    );

    const github = new PlatformGitHub(APP_ENV);
    const results = await Promise.all([
      github.getInstallationTokenWithExpiry(
        "re-cinq/lore",
        WRITE_PERMISSIONS,
        2002,
      ),
      github.getInstallationTokenWithExpiry(
        "re-cinq/lore",
        WRITE_PERMISSIONS,
        2002,
      ),
      github.getInstallationTokenWithExpiry(
        "re-cinq/lore",
        WRITE_PERMISSIONS,
        2002,
      ),
      github.getInstallationTokenWithExpiry(
        "re-cinq/lore",
        WRITE_PERMISSIONS,
        2002,
      ),
    ]);

    expect({
      mintRequests,
      tokens: results.map((result) => result.token).sort(),
    }).toEqual({
      mintRequests: 4,
      tokens: ["ghs_mint_1", "ghs_mint_2", "ghs_mint_3", "ghs_mint_4"],
    });
  });

  it("mints a distinct token for each of two overlapping requests that name one repository id under two spellings of its name", async () => {
    let mintRequests = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        const method = resolveMethod(input, init);

        if (
          method === "POST" &&
          url.endsWith("/app/installations/99999999/access_tokens")
        ) {
          await new Promise((resolve) => setTimeout(resolve, 25));
          mintRequests += 1;

          return jsonResponse(201, {
            token: `ghs_mint_${mintRequests}`,
            expires_at: "2099-01-01T00:00:00Z",
          });
        }

        return jsonResponse(404, { message: "Not Found" });
      }),
    );

    const github = new PlatformGitHub(APP_ENV);
    const results = await Promise.all([
      github.getInstallationTokenWithExpiry(
        "re-cinq/lore",
        WRITE_PERMISSIONS,
        2002,
      ),
      github.getInstallationTokenWithExpiry(
        "re-cinq/Lore-Renamed",
        WRITE_PERMISSIONS,
        2002,
      ),
    ]);

    expect({
      mintRequests,
      tokens: results.map((result) => result.token).sort(),
    }).toEqual({
      mintRequests: 2,
      tokens: ["ghs_mint_1", "ghs_mint_2"],
    });
  });

  it("refuses the caller whose overlapping mint GitHub fails, and still mints a token of its own for the next caller", async () => {
    let mintRequests = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        const method = resolveMethod(input, init);

        if (!isTokenMintRequest(method, url)) {
          return jsonResponse(404, { message: "Not Found" });
        }

        await new Promise((resolve) => setTimeout(resolve, 25));
        mintRequests += 1;

        if (mintRequests === 1) {
          return jsonResponse(500, { message: "Server Error" });
        }

        return jsonResponse(201, {
          token: `ghs_mint_${mintRequests}`,
          expires_at: "2099-01-01T00:00:00Z",
        });
      }),
    );

    const github = new PlatformGitHub(APP_ENV);
    const [first, second] = await Promise.allSettled([
      github.getInstallationTokenWithExpiry(
        "re-cinq/lore",
        WRITE_PERMISSIONS,
        2002,
      ),
      github.getInstallationTokenWithExpiry(
        "re-cinq/lore",
        WRITE_PERMISSIONS,
        2002,
      ),
    ]);

    expect({
      firstRefused: first.status === "rejected",
      secondToken: second.status === "fulfilled" ? second.value.token : null,
      mintRequests,
    }).toEqual({
      firstRefused: true,
      secondToken: "ghs_mint_2",
      mintRequests: 2,
    });
  });

  it("refuses a queued caller once the mint wait limit elapses without calling GitHub for it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const started = createGate();
    const release = createGate();
    let mintRequests = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        const method = resolveMethod(input, init);

        if (!isTokenMintRequest(method, url)) {
          return jsonResponse(404, { message: "Not Found" });
        }

        mintRequests += 1;
        started.open();
        await release.promise;

        return jsonResponse(201, {
          token: `ghs_mint_${mintRequests}`,
          expires_at: "2099-01-01T00:00:00Z",
        });
      }),
    );

    const github = new PlatformGitHub(APP_ENV);
    const [firstMint, secondOutcome] = [
      github.getInstallationTokenWithExpiry(
        "re-cinq/lore",
        WRITE_PERMISSIONS,
        2002,
      ),
      settleOutcome(
        github.getInstallationTokenWithExpiry(
          "re-cinq/lore",
          WRITE_PERMISSIONS,
          2002,
        ),
      ),
    ];

    await clockMovedUntil(() => mintRequests === 1);
    await vi.advanceTimersByTimeAsync(MINT_WAIT_LIMIT_MS);
    const secondSettled = await secondOutcome;

    release.open();
    const firstToken = (await clockMovedFor(firstMint)).token;

    expect({
      firstToken,
      secondError: secondSettled.error,
      mintRequests,
    }).toEqual({
      firstToken: "ghs_mint_1",
      secondError: `Timed out after ${MINT_WAIT_LIMIT_MS}ms waiting for GitHub installation token mint turn`,
      mintRequests: 1,
    });
  });

  it("refuses a caller immediately once the per-key mint queue reaches its limit", async () => {
    const started = createGate();
    const release = createGate();
    let mintRequests = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        const method = resolveMethod(input, init);

        if (!isTokenMintRequest(method, url)) {
          return jsonResponse(404, { message: "Not Found" });
        }

        mintRequests += 1;

        if (mintRequests === 1) {
          started.open();
          await release.promise;
        }

        return jsonResponse(201, {
          token: `ghs_mint_${mintRequests}`,
          expires_at: "2099-01-01T00:00:00Z",
        });
      }),
    );

    const github = new PlatformGitHub(APP_ENV);
    const queuedMints = Array.from({ length: MINT_QUEUE_LIMIT }, () =>
      github.getInstallationTokenWithExpiry(
        "re-cinq/lore",
        WRITE_PERMISSIONS,
        2002,
      ),
    );

    await started.promise;
    await Promise.resolve();
    const overflowSettled = await settleOutcome(
      github.getInstallationTokenWithExpiry(
        "re-cinq/lore",
        WRITE_PERMISSIONS,
        2002,
      ),
    );

    release.open();
    const completedMints = await Promise.all(queuedMints);

    expect({
      overflowError: overflowSettled.error,
      completedCount: completedMints.length,
      mintRequests,
    }).toEqual({
      overflowError: `GitHub installation token mint queue full (${MINT_QUEUE_LIMIT} pending)`,
      completedCount: MINT_QUEUE_LIMIT,
      mintRequests: MINT_QUEUE_LIMIT,
    });
  });
});

async function clockMovedUntil(done: () => boolean): Promise<void> {
  while (!done()) {
    await vi.advanceTimersByTimeAsync(1);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function clockMovedFor<T>(promise: Promise<T>): Promise<T> {
  let settled = false;
  const mark = () => {
    settled = true;
  };

  promise.then(mark, mark);
  await clockMovedUntil(() => settled);

  return promise;
}

function createGate(): { promise: Promise<void>; open: () => void } {
  let open = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });

  return { promise, open };
}

async function settleOutcome<T>(
  promise: Promise<T>,
): Promise<{ error: string | null }> {
  try {
    await promise;

    return { error: null };
  } catch (caught) {
    return {
      error: caught instanceof Error ? caught.message : String(caught),
    };
  }
}

function isTokenMintRequest(method: string, url: string): boolean {
  return (
    method === "POST" &&
    url.endsWith("/app/installations/99999999/access_tokens")
  );
}

function resolveMethod(
  input: string | URL | Request,
  init: RequestInit | undefined,
): string {
  if (init?.method) {
    return init.method.toUpperCase();
  }

  return input instanceof Request ? input.method.toUpperCase() : "GET";
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
