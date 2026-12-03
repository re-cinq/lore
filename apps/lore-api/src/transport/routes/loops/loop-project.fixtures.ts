// A repository Project for the Loops tab's route tests: in-memory settings, a deployment given no floor, and the pull request and issue reads a test hands in.
import { Project } from "@re-cinq/lore-shared";
import {
  InMemorySettings,
  type SeedRepo,
} from "@re-cinq/lore-shared/project/settings/settings-memory.js";
import { noFloorRuns } from "@re-cinq/lore-shared/project/runs/runs-no-floor.js";

/** re-cinq/lore with a row in lore.repos. */
export const ONBOARDED: SeedRepo[] = [{ full_name: "re-cinq/lore" }];

export function loopProject(
  repos: SeedRepo[],
  pulls: object = {},
  github: object = {},
): Project {
  return new Project(
    "re-cinq/lore",
    new Map<string, unknown>([
      ["settings", new InMemorySettings(repos)],
      ["runs", noFloorRuns],
      ["pulls", pulls],
      ["github", github],
    ]),
    {},
  );
}
