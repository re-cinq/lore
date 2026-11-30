import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";

/** How long the pre-upgrade check waits: for one answer from GitHub, and for all of them together. */
export interface CheckLimits {
  requestMs: number;
  deadlineMs: number;
  now?: () => number;
}

/** One request gets 10 seconds, as lore-api's own probes at start do; the whole check two minutes, under the Job's own deadline and Helm's five minutes for a hook. */
export const DEFAULT_CHECK_LIMITS: CheckLimits = {
  requestMs: 10_000,
  deadlineMs: 120_000,
};

/** A fetch that gives up on a request, body included, after `requestMs`, and makes no request once `deadlineMs` have passed since it was built, so a GitHub that does not answer cannot hold the upgrade's hook open. */
export function boundedFetch(
  doFetch: typeof fetch,
  limits: CheckLimits,
): typeof fetch {
  const now = limits.now ?? Date.now;
  const endsAt = now() + limits.deadlineMs;

  return (async (input, init) => {
    const request = `${init?.method ?? "GET"} ${new URL(String(input)).pathname}`;
    const waitMs = Math.min(limits.requestMs, endsAt - now());

    enforceTrue(
      waitMs > 0,
      Error,
      `the check did not finish within ${limits.deadlineMs / 1000} seconds: it stopped before ${request}`,
    );

    return answerWithin(waitMs, request, (signal) =>
      wholeResponse(doFetch(input, { ...init, signal })),
    );
  }) as typeof fetch;
}

async function answerWithin(
  waitMs: number,
  request: string,
  ask: (signal: AbortSignal) => Promise<Response>,
): Promise<Response> {
  const abandon = new AbortController();
  const timer = setTimeout(() => abandon.abort(), waitMs);
  const unanswered = `GitHub did not answer ${request} within ${waitMs / 1000} seconds`;

  try {
    return await Promise.race([
      ask(abandon.signal),
      rejectedOnAbort(abandon.signal, unanswered),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function rejectedOnAbort(signal: AbortSignal, reason: string): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error(reason)));
  });
}

/** The response with its body already read, so a body that never ends is caught by the same wait. */
async function wholeResponse(answer: Promise<Response>): Promise<Response> {
  const response = await answer;
  const body = await response.arrayBuffer();

  return new Response(body.byteLength > 0 ? body : null, {
    status: response.status,
    headers: response.headers,
  });
}
