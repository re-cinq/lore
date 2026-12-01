import { readdir, readFile } from "node:fs/promises";
import type { Pool } from "pg";
import { packManagedNames } from "@re-cinq/lore-shared/project/settings/pack-sync-store.js";
import { createRequire } from "node:module";
import path from "node:path";
import { isFloorProblem } from "@re-cinq/floor-client";
import {
  importPipeline,
  pipelineOf,
  readPipelineFile,
  settingsWithEnvironment,
  withEnvironment,
  type Pipeline,
  type PipelineFile,
  type Put,
} from "@re-cinq/floor-pipeline";
import { withAgentDefinitions } from "@re-cinq/lore-shared/project/agents/pipeline-agents.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { floorClientFrom } from "@re-cinq/lore-shared/floor/floor-client.js";

export { settingsWithEnvironment, withEnvironment };

export interface PipelineText {
  name: string;
  text: string;
}

export interface SeedDeps {
  files(): Promise<PipelineText[]>;
  /** The lines the client's pack holds its own version of: the pack puts those, and a boot must not put Lore's back in front of them. */
  packLines(): Promise<string[]>;
  env: Record<string, string | undefined>;
  /** The agent definitions the floor already holds: those are saved there and never re-seeded from a file. */
  heldAgentDefinitions(): Promise<string[]>;
  /** Puts a pipeline's definitions and answers for each whether the floor already held that content. */
  importPipeline(pipeline: Pipeline): Promise<Put[]>;
}

/** A shipped pipeline file as the floor is given it: each agent a station names built from its agent-defaults .md, and the environment filled in over the pipeline and every agent's settings, never a prompt. */
export function pipelineOfText(
  yamlText: string,
  env: Record<string, string | undefined>,
): Pipeline {
  const document = withAgentDefinitions(
    readPipelineFile(withEnvironment(yamlText, env)),
  );

  return pipelineOf({
    ...document,
    agent_definitions: definitionsWithEnvironment(
      document.agent_definitions,
      env,
    ),
  });
}

function definitionsWithEnvironment(
  definitions: PipelineFile["agent_definitions"],
  env: Record<string, string | undefined>,
): PipelineFile["agent_definitions"] {
  return (
    definitions &&
    Object.fromEntries(
      Object.entries(definitions).map(([name, definition]) => [
        name,
        { settings: settingsWithEnvironment(definition.settings, env) },
      ]),
    )
  );
}

export interface SeedFailure {
  name: string;
  reason: string;
  /** Set when the floor did not judge the file: it never answered, or answered 502, 503 or 504. Such a put is worth trying again; a refusal is not. */
  unreached?: true;
}

export interface Seeded {
  /** What became a new version, as `kind/id`. */
  changed: string[];
  failed: SeedFailure[];
}

/** Puts every shipped pipeline, every time. A version is its content, so a definition the floor already holds is left exactly as it is and an edit made on the floor since stays the latest; only a file that CHANGED here becomes a new version. An agent definition is seeded only when the floor holds none of that name: once there, it is edited on the floor (#3995), and a changed file must not overwrite a saved prompt or a repository's variant. A file the floor refuses is reported and the rest are still put: one unshippable file froze four pipelines for a day when a single throw ended the pass. */
export async function seedFloorPipelines(deps: SeedDeps): Promise<Seeded> {
  const files = await deps.files();
  const held = new Set(await deps.heldAgentDefinitions());
  const packLines = new Set(await deps.packLines());
  const tally: Seeded = { changed: [], failed: [] };

  for (const file of files) {
    await putOne(deps, { held, packLines }, file, tally);
  }

  return { changed: [...new Set(tally.changed)], failed: tally.failed };
}

interface Skips {
  held: ReadonlySet<string>;
  packLines: ReadonlySet<string>;
}

async function putOne(
  deps: SeedDeps,
  { held, packLines }: Skips,
  file: PipelineText,
  tally: Seeded,
): Promise<void> {
  try {
    const pipeline = unseededOnly(pipelineOfText(file.text, deps.env), held);

    if (packLines.has(pipeline.line?.id ?? "")) {
      return;
    }
    const puts = await deps.importPipeline(pipeline);

    tally.changed.push(...puts.filter((put) => put.changed).map(putName));
  } catch (cause) {
    tally.failed.push(failureOf(file.name, cause));
  }
}

function failureOf(name: string, cause: unknown): SeedFailure {
  const failure = { name, reason: reasonOf(cause) };

  return floorUnreached(cause) ? { ...failure, unreached: true } : failure;
}

/** The statuses a proxy or a floor that is starting answers with. A 500 is the floor failing on the file itself, so it is reported as a refusal and not tried again. */
const UNAVAILABLE = new Set([502, 503, 504]);

/** What says nothing about the file: a 502, 503 or 504, a fetch that got no connection (undici throws a TypeError named "fetch failed"; any other TypeError is a bug in the put path) and a timeout. The floor restarts during the same upgrade that restarts lore-api. */
function floorUnreached(cause: unknown): boolean {
  if (isFloorProblem(cause)) {
    return UNAVAILABLE.has(cause.status);
  }

  return cause instanceof Error && (fetchFailed(cause) || timedOut(cause));
}

function fetchFailed(cause: Error): boolean {
  return cause instanceof TypeError && cause.message === "fetch failed";
}

function timedOut(cause: Error): boolean {
  return cause.name === "TimeoutError";
}

function unseededOnly(pipeline: Pipeline, held: ReadonlySet<string>): Pipeline {
  const { agentDefinitions } = pipeline;

  return {
    ...pipeline,
    agentDefinitions: agentDefinitions.filter((named) => !held.has(named.id)),
  };
}

// A 400's title alone ("invalid line body") hid the two unseeded binds that kept feature-planning off the floor for four days (#3487): the floor's problem list rides along.
function reasonOf(cause: unknown): string {
  if (isFloorProblem(cause) && cause.errors?.length) {
    return `${cause.message}: ${cause.errors.join("; ")}`;
  }

  return cause instanceof Error ? cause.message : String(cause);
}

function putName(put: Put): string {
  return `${put.kind}/${put.id}`;
}

export function productionSeedDeps(
  env: Record<string, string | undefined> = process.env,
  pool: Pool | null = null,
): SeedDeps {
  const floor = floorAccessOf(env);

  return {
    env,
    files: readFloorPipelineFiles,
    packLines: () => packManagedNames(pool, "pipelines", env),
    heldAgentDefinitions: async () =>
      (await floorClientFrom(env).agentDefinitions.list()).map((row) => row.id),
    importPipeline: (pipeline) => importPipeline(floor, pipeline),
  };
}

function floorAccessOf(env: Record<string, string | undefined>) {
  const access = {
    url: env.FLOOR_API_URL ?? "",
    token: env.FLOOR_SERVICE_TOKEN ?? "",
  };

  enforceTrue(
    access.url && access.token,
    Error,
    "FLOOR_API_URL and FLOOR_SERVICE_TOKEN must both be set to seed the floor",
  );

  return access;
}

export async function readFloorPipelineFiles(): Promise<PipelineText[]> {
  const dir = floorPipelinesDir();
  const names = (await readdir(dir)).filter((name) => name.endsWith(".yaml"));

  return Promise.all(
    names.map(async (name) => ({
      name,
      text: await readFile(path.join(dir, name), "utf-8"),
    })),
  );
}

// Sits beside the compiled index of the assembly-lines package, where its build copies the folder.
function floorPipelinesDir(): string {
  const entry = createRequire(import.meta.url).resolve(
    "@re-cinq/lore-assembly-lines",
  );

  return path.join(path.dirname(entry), "floor-pipelines");
}
