import "server-only";
import { apiFetch, type FetchOptions } from "./client";
import type { ApiResult } from "./result";
import type { components } from "./schema";
import type { PackSync } from "./pack";

// `lore.repos` reads, typed once — replaces nine call sites' own SELECTs. RepoRecord aliases the libs/shared model via openapi.json/schema.d.ts; timestamps arrive as ISO strings (server types them as Date).
export type RepoRecord = components["schemas"]["Repo"];

/** A repo row plus the pipeline counts the repo list renders beside it. */
export type RepoWithCounts = components["schemas"]["RepoList"]["repos"][number];

/** One repo row; no row is a 404 result, not a throw — pages render "not found" rather than crashing the route. */
export function getRepo(
  fullName: string,
  options?: FetchOptions,
): Promise<ApiResult<RepoRecord>> {
  return apiFetch("lore-api", `/api/repos/${fullName}`, options);
}

/** The Utopia knowledge bases a repository may link for cross-repo context; none when lore-api has no Utopia access. */
export function listLinkableBases(
  fullName: string,
): Promise<ApiResult<components["schemas"]["UtopiaLinkableBases"]>> {
  return apiFetch("lore-api", `/api/repos/${fullName}/utopia/linkable-bases`);
}

/** ONE page of onboarded repos, newest first, at most `MAX_PAGE_LIMIT` rows — see {@link listAllRepos}. */
export function listRepos(
  limit?: number,
  offset?: number,
): Promise<ApiResult<{ repos: RepoWithCounts[]; total: number }>> {
  const query =
    limit === undefined && offset === undefined
      ? ""
      : `?limit=${limit ?? PAGE}&offset=${offset ?? 0}`;

  return apiFetch("lore-api", `/api/repos${query}`);
}

/** lore-api CLAMPS `limit` to this (mirrors `MAX_PAGE_LIMIT`) — a bigger ask is silently trimmed; paging is the only way past it. */
const PAGE = 100;

/** EVERY onboarded repo, paged past `/api/repos`'s 100-row clamp; a failed page returns the FAILURE, never rows gathered so far, so a short list can't pass as complete. */
export async function listAllRepos(): Promise<
  ApiResult<{ repos: RepoWithCounts[]; total: number }>
> {
  const repos: RepoWithCounts[] = [];

  for (;;) {
    const page = await listRepos(PAGE, repos.length);

    if (page.status !== "ok") {
      return page;
    }
    const { total } = page.data;

    const { repos: pageRepos } = page.data;

    repos.push(...pageRepos);

    // An empty page ends the walk even when `total` disagrees — a stale count (repo deleted mid-read) would otherwise loop forever.
    if (pageRepos.length === 0 || repos.length >= total) {
      return { status: "ok", data: { repos, total } };
    }
  }
}

/** Installation repos not yet in lore.repos — the candidates for onboarding. */
export function listAvailableRepos(): Promise<
  ApiResult<{ full_name: string }[]>
> {
  return apiFetch("lore-api", "/api/repos/available");
}

/** Throws naming why, rather than answering `[]` on an unreachable lore-api — an outage must not render as "no repos" (worst on the home page's onboard-your-first-repo empty state). */
export function reposOrThrow<T>(result: ApiResult<T>): T {
  if (result.status !== "ok") {
    throw new Error(
      `repo list unavailable: ${
        result.status === "error"
          ? result.message
          : "LORE_API_URL not configured"
      }`,
    );
  }

  return result.data;
}

/** The onboarding result lore-api answers with when the guard clears. */
export type OnboardResult = Extract<
  components["schemas"]["OnboardResult"],
  { repo_id: string }
>;

/** The 409 body when the guard refuses: which block fired, and the task holding the repo when that is the reason. */
export interface OnboardBlockedBody {
  blocked: "in-flight" | "already-onboarded" | "pr-open";
  error: string;
  task_id: string | null;
}

/** Queues an `onboard` task; lore-api owns the duplicate guard (one transaction, per-repo advisory lock) — web-ui used to run its own mirror of that same rule. */
export function onboardRepo(
  fullName: string,
  options: { reonboard?: boolean } = {},
): Promise<ApiResult<OnboardResult>> {
  return apiFetch("lore-api", "/api/onboard", {
    method: "POST",
    body: { repo: fullName, ...(options.reonboard ? { reonboard: true } : {}) },
  });
}

/** Org-wide `lore.settings` plus the repo count the settings page shows. */
export function getOrgSettings(): Promise<
  ApiResult<{
    settings: { key: string; value: string; updated_at: string }[];
    repo_count: number;
    pack_sync: PackSync | null;
  }>
> {
  return apiFetch("lore-api", "/api/settings");
}

/** Upsert org settings by key — a blank value leaves the stored one alone, since the form posts every field and an untouched secret arrives empty. */
export function putOrgSettings(
  entries: { key: string; value: string }[],
): Promise<ApiResult<{ ok: true }>> {
  return apiFetch("lore-api", "/api/settings", {
    method: "PUT",
    body: { entries },
  });
}

/** The repo settings write: a merge into the stored block, not a replace. */
export function putRepoSettings(
  repo: string,
  patch: { team?: string | null; settings?: Record<string, unknown> },
): Promise<ApiResult<{ ok: true }>> {
  return apiFetch("lore-api", `/api/repos/${repo}/settings`, {
    method: "PUT",
    body: patch,
  });
}

/** Previews (`dry_run`) or does the move of the public mirror's stored knowledge to this repository (specs/public-mirror); a real run needs `confirm` to be the mirror's full name. */
export function moveMirror(
  repo: string,
  body: { confirm?: string; dry_run: boolean },
): Promise<ApiResult<components["schemas"]["MirrorMoveResult"]>> {
  return apiFetch("lore-api", `/api/repos/${repo}/mirror/move`, {
    method: "POST",
    body,
  });
}

/** Marks a repository set up by hand as onboarded, so its loops may start work. */
export function markRepoOnboarded(
  repo: string,
): Promise<ApiResult<components["schemas"]["RepoMarkOnboarded"]>> {
  return apiFetch("lore-api", `/api/repos/${repo}/onboarded`, {
    method: "PUT",
    body: {},
  });
}

/** Asks lore-api for the repository's Lore workflow pull request now (#4340): the answer is that the request was taken, and the stations open the pull request as the App. */
export function requestWorkflowUpdate(
  repo: string,
): Promise<ApiResult<components["schemas"]["RepoWorkflowUpdate"]>> {
  return apiFetch("lore-api", `/api/repos/${repo}/workflow-update`, {
    method: "POST",
  });
}

/** Where the repository's workflow update stands (#4340): the open pull request and the error the workflow step last recorded. lore-api answers it to a person with write on the repository. */
export function getWorkflowUpdateStatus(
  repo: string,
): Promise<ApiResult<components["schemas"]["RepoWorkflowUpdateStatus"]>> {
  return apiFetch("lore-api", `/api/repos/${repo}/workflow-update`);
}
