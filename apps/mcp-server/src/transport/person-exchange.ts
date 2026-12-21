// The third kind of caller at the gateway (ADR-057 section 3): a person whose client signed in with OAuth. The gateway never forwards that token; it trades it at lore-api's token endpoint, with its own LORE_GATEWAY_TOKEN, for a lore-api token of the same person, and keeps the answer for its life less a minute, keyed by the SHA-256 of the person's token, at most 1,000 entries, the oldest dropped first.

import { createHash } from "node:crypto";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";

export type PersonExchangeFn = (subject: string) => Promise<string | null>;

export interface PersonExchangeOptions {
  /** lore-api's address inside the cluster. */
  apiUrl: string;
  gatewayToken: string;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
}

interface Kept {
  token: string;
  usableUntil: number;
}

const MAX_KEPT = 1000;
const MARGIN_MS = 60_000;
const EXCHANGE_FORM = {
  grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
  subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
};

/** The lore-api token for a person's bearer, or null when lore-api refuses it (another audience, expired, ended). */
export function personExchange(
  options: PersonExchangeOptions,
): PersonExchangeFn {
  const kept = new Map<string, Kept>();
  const now = options.now ?? Date.now;

  return async (subject) => {
    const key = createHash("sha256").update(subject).digest("hex");
    const hit = kept.get(key);

    if (hit && hit.usableUntil > now()) {
      return hit.token;
    }
    kept.delete(key);
    const answer = await exchangeAt(options, subject);

    return answer && keep(kept, key, answer, now());
  };
}

interface ExchangeAnswer {
  access_token: string;
  expires_in: number;
}

// lore-api answers an exchange from one indexed read; a caller is refused rather than left waiting on an answer that does not come.
const EXCHANGE_TIMEOUT_MS = 10_000;

async function exchangeAt(
  options: PersonExchangeOptions,
  subject: string,
): Promise<ExchangeAnswer | null> {
  const doFetch = options.fetch ?? globalThis.fetch;
  const res = await doFetch(tokenUrlOf(options.apiUrl), {
    signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
    method: "POST",
    headers: {
      authorization: `Bearer ${options.gatewayToken}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      ...EXCHANGE_FORM,
      subject_token: subject,
    }).toString(),
  });

  return res.ok ? ((await res.json()) as ExchangeAnswer) : null;
}

function tokenUrlOf(apiUrl: string): string {
  return `${apiUrl.replace(/\/$/, "")}/api/oauth/token`;
}

function keep(
  kept: Map<string, Kept>,
  key: string,
  answer: ExchangeAnswer,
  now: number,
): string {
  const usableUntil = now + answer.expires_in * 1000 - MARGIN_MS;

  if (usableUntil > now) {
    kept.set(key, { token: answer.access_token, usableUntil });
  }

  if (kept.size > MAX_KEPT) {
    const [oldest] = kept.keys();

    kept.delete(oldest);
  }

  return answer.access_token;
}

/** The exchange a gateway that offers sign-in uses; none where it offers none. It calls lore-api at LORE_API_URL with LORE_GATEWAY_TOKEN, and refuses to start without them. */
export function personExchangeFor(
  signIn: object | undefined,
  env: Record<string, string | undefined> = process.env,
): PersonExchangeFn | undefined {
  if (!signIn) {
    return undefined;
  }
  const apiUrl = env.LORE_API_URL ?? "";
  const gatewayToken = env.LORE_GATEWAY_TOKEN ?? "";

  enforceTrue(
    apiUrl && gatewayToken,
    Error,
    "LORE_MCP_PUBLIC_URL needs LORE_API_URL and LORE_GATEWAY_TOKEN: the gateway exchanges a person's token at lore-api",
  );

  return personExchange({ apiUrl, gatewayToken });
}
