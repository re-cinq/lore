import "server-only";
import { apiFetch } from "./client";
import type { ApiResult } from "./result";
import type { components } from "./schema";

/** Onboarding state and activity for a repo, including when GitHub last sent a webhook. */
export function getRepoStatus(
  fullName: string,
): Promise<ApiResult<components["schemas"]["RepoStatus"]>> {
  return apiFetch("lore-api", `/api/repo-status?repo=${fullName}`);
}
