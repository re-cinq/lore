import { createGraphlessProject } from "@re-cinq/lore-shared/project/graphless-project.js";
import type { Project } from "@re-cinq/lore-shared";
import type {
  FloorRuns,
  RunsOf,
} from "@re-cinq/lore-shared/project/runs/runs.js";
import { getPool } from "@re-cinq/lore-server-core/platform/db.js";
import { pipelineRepositories } from "./pipeline-boot.js";

/** No Dgraph when LORE_DGRAPH_HTTP is unset (trace reads the graph when configured). */
export function projectFor(
  repo: string,
  env?: NodeJS.ProcessEnv,
): Promise<Project> {
  return createGraphlessProject(repo, {
    pool: getPool(),
    service: "lore-api",
    env,
    providers: { pipeline: pipelineRepositories() },
  });
}

/** The repository's runs on the floor. */
export const runsOf: RunsOf<keyof FloorRuns> = async (repo) =>
  (await projectFor(repo)).runs;
