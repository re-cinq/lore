// One request that asks the trace port many times, such as the coverage of many changed files at once, run as one call of the port: the adapters that limit what one call has in flight (the Utopia port's gate of eight reads) apply that limit to all of the request's reads together, however many it starts at once.

import { AsyncLocalStorage } from "node:async_hooks";

/** What the reads started inside one trace call share; an adapter keeps its own limit here the first time it is asked for it. */
export interface TraceCall {
  shared: Map<string, unknown>;
}

const calls = new AsyncLocalStorage<TraceCall>();

/** Runs `work` as one trace call: every read it starts, at any depth, shares the call's limits. */
export function inOneTraceCall<T>(work: () => Promise<T>): Promise<T> {
  return calls.run({ shared: new Map() }, work);
}

/** What the current trace call shares under `key`, made once by `make`; outside a trace call a fresh one each time. */
export function sharedInTraceCall<T>(key: string, make: () => T): T {
  const call = calls.getStore();

  if (!call) {
    return make();
  }

  if (!call.shared.has(key)) {
    call.shared.set(key, make());
  }

  return call.shared.get(key) as T;
}
