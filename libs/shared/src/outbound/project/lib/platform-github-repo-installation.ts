// Two reads an onboarding run makes as the App before it writes: which repository a name resolves to today, and which installation of the App holds it.

import type { Octokit } from "octokit";
import { split } from "./platform-github-support.js";

/** The numeric id and the full name GitHub gives for the name; a renamed repository answers under its old name with its new one. */
export async function repoNamedOnGithub(
  ok: Octokit,
  repo: string,
): Promise<{ id: number; fullName: string }> {
  const [owner, name] = split(repo);
  const found = await ok.request("GET /repos/{owner}/{repo}", {
    owner,
    repo: name,
  });

  return { id: Number(found.data.id), fullName: found.data.full_name };
}

/** The installation of the App that holds the repository, and whether GitHub has it suspended; null when none holds it. Read with the App's own token, which the client sends for this route. */
export async function installationOfRepo(
  ok: Octokit,
  repo: string,
): Promise<{ id: string; suspended: boolean } | null> {
  const [owner, name] = split(repo);

  try {
    const route = "GET /repos/{owner}/{repo}/installation";
    const held = (await ok.request(route, { owner, repo: name })).data;

    return { id: String(held.id), suspended: Boolean(held.suspended_at) };
  } catch (error) {
    if ((error as { status?: number }).status === 404) {
      return null;
    }
    throw error;
  }
}
