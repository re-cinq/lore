import { createGraphlessProject } from "@re-cinq/lore-shared/project/graphless-project.js";
import type { PgPool, Project } from "@re-cinq/lore-shared";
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

/** Builds one repository's Project over a pool. */
export type BuildProject = (pool: PgPool, repo: string) => Promise<Project>;

/** How many repositories a pool keeps a Project for; a route may name any repository a service token asks for, so the oldest is forgotten past this. */
export const PROJECTS_PER_POOL = 256;

const projectsOnPool = new WeakMap<PgPool, Map<string, Promise<Project>>>();

/** The repository's Project over the pool a route was handed rather than the process's, its `pipeline.*` adapters over that pool too; built once per repository and pool, since every port reads its store afresh on each call. A build that failed is forgotten, so the next request builds it again. */
export function projectOn(
  pool: PgPool,
  repo: string,
  build: BuildProject = graphlessProjectOn,
): Promise<Project> {
  const projects = projectsOf(pool);

  return projects.get(repo) ?? remembered(projects, repo, build(pool, repo));
}

function graphlessProjectOn(pool: PgPool, repo: string): Promise<Project> {
  return createGraphlessProject(repo, {
    pool,
    service: "lore-api",
    providers: {},
  });
}

function projectsOf(pool: PgPool): Map<string, Promise<Project>> {
  const projects =
    projectsOnPool.get(pool) ?? new Map<string, Promise<Project>>();

  projectsOnPool.set(pool, projects);

  return projects;
}

function remembered(
  projects: Map<string, Promise<Project>>,
  repo: string,
  project: Promise<Project>,
): Promise<Project> {
  projects.set(repo, project);

  for (const oldest of [...projects.keys()].slice(0, -PROJECTS_PER_POOL)) {
    projects.delete(oldest);
  }
  project.catch(() => projects.delete(repo));

  return project;
}

/** The repository's runs on the floor. */
export const runsOf: RunsOf<keyof FloorRuns> = async (repo) =>
  (await projectFor(repo)).runs;
