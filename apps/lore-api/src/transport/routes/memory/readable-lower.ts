import type { Request } from "@hapi/hapi";
import { readableReposOf } from "../../http/repo-guard.js";

/** Repositories the person can read, lower-cased; null when the caller is unscoped. */
export function readableLower(request: Request): string[] | null {
  return readableReposOf(request)?.map((name) => name.toLowerCase()) ?? null;
}
