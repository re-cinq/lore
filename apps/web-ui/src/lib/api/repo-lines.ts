import "server-only";
import { apiFetch } from "./client";
import type { ApiResult } from "./result";
import type { components } from "./schema";

export type RepoLines = components["schemas"]["RepoLines"];

export type RepoLine = RepoLines["lines"][number];

/** The repository's own lines (its `.lore/lines` folders) as its last sync listed them. */
export function listRepoLines(repo: string): Promise<ApiResult<RepoLines>> {
  return apiFetch("lore-api", `/api/repos/${repo}/lines`);
}
