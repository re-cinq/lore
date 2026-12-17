import "server-only";
import { apiFetch } from "./client";
import type { ApiResult } from "./result";
import type { components } from "./schema";

export type RepoSecrets = components["schemas"]["RepoSecrets"];
export type RepoSecretChanged = components["schemas"]["RepoSecretSet"];

const pathOf = (repo: string, key?: string): string =>
  `/api/repos/${repo}/secrets${key === undefined ? "" : `/${encodeURIComponent(key)}`}`;

/** The keys of the repository's agent secrets with their state; never a value. */
export function listRepoSecrets(repo: string): Promise<ApiResult<RepoSecrets>> {
  return apiFetch("lore-api", pathOf(repo));
}

/** Sets one key, replacing the value it had. */
export function setRepoSecret(
  repo: string,
  key: string,
  value: string,
): Promise<ApiResult<RepoSecretChanged>> {
  return apiFetch("lore-api", pathOf(repo, key), {
    method: "PUT",
    body: { value },
  });
}

/** Removes one key from every cluster. */
export function deleteRepoSecret(
  repo: string,
  key: string,
): Promise<ApiResult<RepoSecretChanged>> {
  return apiFetch("lore-api", pathOf(repo, key), { method: "DELETE" });
}
