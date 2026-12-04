// A repository's webhooks on GitHub, read for the hook's status on the repository page.
import type { Octokit } from "octokit";
import type { RepoHook } from "../../../domain/webhook-status.js";
import { split } from "./platform-github-support.js";

/** One page of 100: a repository carries a handful of hooks, and Lore's is the one that matters. */
const HOOKS_PER_PAGE = 100;

export async function listHooks(
  ok: Octokit,
  repo: string,
): Promise<RepoHook[]> {
  const [owner, name] = split(repo);
  const { repos } = ok.rest;
  const { data: hooks } = await repos.listWebhooks({
    owner,
    repo: name,
    per_page: HOOKS_PER_PAGE,
  });

  return hooks as unknown as RepoHook[];
}
