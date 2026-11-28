import type { Octokit } from "octokit";
import type { Pool } from "pg";
import type { Project } from "@re-cinq/lore-shared";
import { buildOctokit } from "@re-cinq/lore-shared/project/lib/platform-github-auth.js";
import { projectFor } from "../../outbound/project-boot.js";
import { servedActingEnv } from "./acting-env.js";

/** The repository's GitHub ports as whoever is asking (FR-290): the person's own token while a person's request is served, the App for any other caller. A handler that can change GitHub takes its ports here, never from `projectFor(repo)` alone. */
export async function actingProjectFor(
  repo: string,
  pool: Pool,
): Promise<Project> {
  return projectFor(repo, await servedActingEnv(pool));
}

/** The GitHub client of whoever is asking: the served person's own, or the App's client `app` builds for any other caller. Unthrottled, as the App's clients for a handful of writes are. */
export async function actingOctokit(
  pool: Pool,
  app: () => Promise<Octokit>,
): Promise<Octokit> {
  const env = await servedActingEnv(pool);

  return env ? buildOctokit(env, { throttle: { enabled: false } }) : app();
}
