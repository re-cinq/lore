// The name a station says GitHub gives a repository now (#4341): the stations read it from GitHub for the repository's id, and lore-api reads it again before it calls GitHub on it, so a caller of these routes can never point the App at another repository than the one whose row it named.

import type { Pool } from "pg";
import type { Octokit } from "octokit";
import { z } from "zod";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { repoNamedOnGithub } from "@re-cinq/lore-shared/project/lib/platform-github-repo-installation.js";

/** The body field both onboarding routes of the stations take: `owner/name`, left out when the row's name is the one GitHub gives. */
export const GithubRepoName = z
  .string()
  .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)
  .optional();

/** The repository a request acts on: `stored` is the name its row holds, which every database read and write of the request uses, and `github` the name GitHub is called on. `found` is false when no row holds the name. */
export interface ConfirmedRepo {
  stored: string;
  github: string;
  found: boolean;
}

/** Finds the row of `stored` in any letter case, as the repository guard does, and confirms the name GitHub is called on: `named`, or the name the row holds when no other was sent. Refuses with 409, having changed nothing, unless GitHub answers that name with the id the row holds: the row's own name too, which GitHub may have given to another repository since the row was written. Two cases are not confirmed and GitHub is not asked: a name no row holds, which is answered as not found for the route to decide, and a row that holds no id, asked for under its own name, because there is nothing to compare GitHub's answer with. */
export async function confirmedGithubName(
  pool: Pool,
  octokit: Octokit,
  { stored, named }: { stored: string; named: string | undefined },
): Promise<ConfirmedRepo> {
  const row = await rowNamed(pool, stored);

  if (row === null) {
    return { stored, github: named ?? stored, found: false };
  }
  const github = named ?? row.full_name;

  if (row.github_id !== null || github !== row.full_name) {
    await enforceHeldId(octokit, github, row);
  }

  return { stored: row.full_name, github, found: true };
}

interface NamedRow {
  full_name: string;
  github_id: string | null;
}

async function enforceHeldId(
  octokit: Octokit,
  github: string,
  row: NamedRow,
): Promise<void> {
  const onGithub = await repoNamedOnGithub(octokit, github);

  enforceTrue(
    String(onGithub.id) === row.github_id,
    apiError(409),
    `${github} is GitHub repository ${onGithub.id}, and the row of ${row.full_name} holds ${row.github_id === null ? "no repository id" : `repository ${row.github_id}`}`,
  );
}

async function rowNamed(pool: Pool, name: string): Promise<NamedRow | null> {
  const { rows } = await pool.query<NamedRow>(
    "SELECT full_name, github_id FROM lore.repos WHERE lower(full_name) = lower($1) LIMIT 1",
    [name],
  );

  const row = rows.at(0);

  return row
    ? { full_name: row.full_name, github_id: row.github_id ?? null }
    : null;
}
