import { AsyncLocalStorage } from "node:async_hooks";

const ownCall = new AsyncLocalStorage<"gateway">();

/** Runs `work` as the gateway itself: calls to lore-api that no caller's request stands behind (the skills registry's catalogue read, the version report at start). */
export function asGatewayItself<T>(work: () => T): T {
  return ownCall.run("gateway", work);
}

/** The credential source a gateway of this mode answers with. */
export function apiTokenSourceFor(
  mode: string | undefined,
): () => string | undefined {
  return mode === "people" ? peopleApiToken : gatewayApiToken;
}

/** The gateway's API credential where no caller's bearer is forwarded: LORE_GATEWAY_TOKEN for its own calls when set, else the shared token while the install still names one. lore-api accepts LORE_GATEWAY_TOKEN on the gateway's own routes only, so it is never offered for a tool call. */
export function gatewayApiToken(): string | undefined {
  const own = ownCall.getStore() ? process.env.LORE_GATEWAY_TOKEN : undefined;

  return own || process.env.LORE_INGEST_TOKEN;
}

/** A people gateway's API credential where no caller's bearer is forwarded: LORE_GATEWAY_TOKEN for its own calls and nothing else, so a call no signed-in person stands behind never borrows the install's shared token (ADR-057). */
export function peopleApiToken(): string | undefined {
  return ownCall.getStore() ? process.env.LORE_GATEWAY_TOKEN : undefined;
}
