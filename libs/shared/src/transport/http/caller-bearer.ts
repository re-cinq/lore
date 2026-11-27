/** The bearer token of the request being served, carried through async context so outbound calls can forward it per request. */
import { AsyncLocalStorage } from "node:async_hooks";

const callerBearer = new AsyncLocalStorage<string>();

/** Runs `work` with `token` as the caller's bearer for everything it awaits. */
export function withCallerBearer<T>(token: string, work: () => T): T {
  return callerBearer.run(token, work);
}

/** The bearer of the request in flight, or undefined outside one. */
export function currentCallerBearer(): string | undefined {
  return callerBearer.getStore();
}
