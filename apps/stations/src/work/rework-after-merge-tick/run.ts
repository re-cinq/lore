// Binds the rework-after-merge sweep to the ports this process holds (composition root).
import type { Project } from "@re-cinq/lore-shared";
import { projectFor } from "../../outbound/project-boot.js";
import { settings } from "../../outbound/queues.js";
import { reworkAfterMergeTick } from "./rework-after-merge-tick.js";

export async function runReworkAfterMergeTick(): Promise<string> {
  const project = projectOncePerRepo();

  return reworkAfterMergeTick({
    repos: async () =>
      (await settings().onboardedRepos()).map((repo) => repo.full_name).sort(),
    listMergedSince: async (repo, since) =>
      (await project(repo)).pulls.listMergedSince(since),
    listFiles: async (repo, prNumber) =>
      (await project(repo)).pulls.listFiles(prNumber),
    now: () => new Date(),
  });
}

/** One Project per repo per sweep, so every read of a repo shares one GitHub client and its installation token. */
function projectOncePerRepo(): (repo: string) => Promise<Project> {
  const projects = new Map<string, Promise<Project>>();

  return (repo) => {
    const project = projects.get(repo) ?? projectFor(repo);

    projects.set(repo, project);

    return project;
  };
}
