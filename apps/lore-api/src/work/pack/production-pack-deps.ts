import { hostname } from "node:os";
import type { Pool } from "pg";
import type { FloorClient } from "@re-cinq/floor-client";
import {
  importPipeline,
  readPipelineFile,
  settingsWithEnvironment,
} from "@re-cinq/floor-pipeline";
import { githubHost } from "@re-cinq/lore-shared/github-host.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { floorClientFrom } from "@re-cinq/lore-shared/floor/floor-client.js";
import {
  FloorAgentDefs,
  type Variant,
} from "@re-cinq/lore-shared/project/agents/agent-defs-floor.js";
import { PgRepoPackSyncs } from "@re-cinq/lore-shared/project/repo-pack-syncs/repo-pack-syncs-pg.js";
import {
  DbLeaseBackend,
  type LeaseBackend,
} from "@re-cinq/lore-shared/project/leases/lease-backends.js";
import { PgGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-pg.js";
import { PlatformGitHub } from "@re-cinq/lore-shared/project/lib/platform-github.js";
import { loadSkillDefaults } from "@re-cinq/lore-shared/agent-defaults/skill-defaults-files.js";
import { PgSkillDefs } from "@re-cinq/lore-shared/project/skills/skill-defs-pg.js";
import {
  shippedFloorAgents,
  type FloorAgentSettings,
} from "@re-cinq/lore-shared/project/agents/pipeline-agents.js";
import {
  readPackSync,
  writePackSync,
} from "@re-cinq/lore-shared/project/settings/pack-sync-store.js";
import {
  pipelineOfText,
  readFloorPipelineFiles,
} from "../floor/seed-floor-pipelines.js";
import type { PackDeps } from "./apply-pack.js";
import { fetchPack, type PackReader } from "./fetch-pack.js";
import { agentBodyOf, packSettingsOf } from "./floor-agent-settings.js";
import { packConfig } from "@re-cinq/lore-shared/pack-config.js";
import { packOverlay } from "./pack-loader.js";
import { layersBelow, type RepoPackCheckDeps } from "./repo-pack-check.js";
import { belowVersionOf } from "./below-version.js";
import {
  syncRepoPackUnderLease,
  type LeasedRepoPackSync,
  type RepoPackSyncDeps,
} from "./sync-repo-pack.js";
import type { RepoLinesFloor } from "./sync-repo-lines.js";
import { PgSettings } from "@re-cinq/lore-shared/project/settings/settings-pg.js";
import { baseImageOf } from "@re-cinq/lore-shared/project/agents/agent-defs.js";
import { readRepoPack, type RepoPackView } from "./read-repo-pack.js";
import { syncPack, type PackSyncResult } from "./sync-pack.js";

type Env = Record<string, string | undefined>;

export function productionPackDeps(
  pool: Pool,
  env: Env = process.env,
): PackDeps {
  return {
    config: packConfig(env),
    env,
    loreRelease: async () => env.LORE_RELEASE || null,
    now: () => new Date(),
    fetch: () => fetchPack(githubPackReader(pool, env), packConfigOf(env)),
    shipped: shippedCatalog,
    ...floorPorts(env),
    ...skillPorts(pool),
    readSync: () => readPackSync(pool),
    writeSync: (state) => writePackSync(pool, state),
  };
}

/** The sync a boot, a push, a tick or a button runs: under the lease, so one replica applies at a time. */
export function syncProductionPack(
  pool: Pool,
  env: Env = process.env,
): Promise<PackSyncResult> {
  return syncPack(productionPackDeps(pool, env), ...replicaLease(pool));
}

/** The sync a push or a tick runs for one repository, under its lease. */
export function syncProductionRepoPack(
  pool: Pool,
  repo: string,
  env: Env = process.env,
): Promise<LeasedRepoPackSync> {
  const [leases, holder] = replicaLease(pool);

  return syncRepoPackUnderLease(
    repoPackSyncDeps(pool, env),
    { leases, holder },
    repo,
  );
}

/** The ports of a repository's pack sync: GitHub to read `.lore/`, the floor for its variants and lines, Postgres for its skills and its last sync. */
export function repoPackSyncDeps(
  pool: Pool,
  env: Env = process.env,
): RepoPackSyncDeps {
  const reader = githubPackReader(pool, env);

  return {
    now: () => new Date(),
    reader,
    belowVersion: async () =>
      belowVersionOf(env.LORE_BUILD_SHA, await packHeadCommit(reader, env)),
    below: () => layersBelowRepositories(pool, env),
    loreValues: env,
    floor: floorAgentDefs(env),
    lines: repoLinesFloor(env),
    skills: new PgSkillDefs(pool),
    syncs: new PgRepoPackSyncs(pool),
  };
}

/** Every agent definition the floor holds, variants included. */
export function floorAgentRows(env: Env = process.env) {
  return floorClientFrom(env).agentDefinitions.list();
}

function repoLinesFloor(env: Env): RepoLinesFloor {
  const floor = floorClientFrom(env);
  const access = floorAccessOf(env);

  return {
    lines: floor.lines,
    stations: floor.stations,
    agentDefinitions: floor.agentDefinitions,
    blobs: floor.blobs,
    importPipeline: (pipeline) => importPipeline(access, pipeline),
  };
}

function floorAgentDefs(env: Env) {
  return new FloorAgentDefs(floorClientFrom(env).agentDefinitions);
}

async function packHeadCommit(reader: PackReader, env: Env) {
  const config = packConfig(env);

  return config ? reader.headCommit(config.repo, config.ref) : null;
}

function replicaLease(pool: Pool): [LeaseBackend, string] {
  return [new DbLeaseBackend(pool), `${hostname()}:${process.pid}`];
}

function packConfigOf(env: Env) {
  const config = packConfig(env);

  enforceTrue(config, Error, "LORE_PACK_REPO is not set");

  return config;
}

type FloorPorts = Pick<
  PackDeps,
  | "floorAgent"
  | "putAgent"
  | "importPipeline"
  | "archivePipeline"
  | "putShippedPipeline"
>;

function floorPorts(env: Env): FloorPorts {
  const floor = floorClientFrom(env);
  const access = floorAccessOf(env);

  return {
    ...agentPorts(floor.agentDefinitions),
    importPipeline: (pipeline) => importPipeline(access, pipeline),
    archivePipeline: (name) => floor.lines.archive(name),
    putShippedPipeline: async (name) => {
      await importPipeline(access, await shippedPipeline(name, env));
    },
  };
}

function skillPorts(
  pool: Pool,
): Pick<PackDeps, "orgSkill" | "putSkill" | "removeSkill"> {
  const skills = new PgSkillDefs(pool);

  return {
    orgSkill: (name) => skills.orgSkill(name),
    putSkill: (skill) => skills.putOrgSkill(skill),
    removeSkill: (name) => skills.deleteOrgSkill(name),
  };
}

function floorAccessOf(env: Env) {
  return {
    url: env.FLOOR_API_URL ?? "",
    token: env.FLOOR_SERVICE_TOKEN ?? "",
  };
}

function agentPorts(
  definitions: FloorClient["agentDefinitions"],
): Pick<PackDeps, "floorAgent" | "putAgent"> {
  return {
    floorAgent: async (name) => {
      const held = await definitions.get(name);

      return held && packSettingsOf(held.body.settings);
    },
    // The body is read first and written back whole, so a repository's variant of the agent stays.
    putAgent: async (name, settings) => {
      const held = await definitions.get(name);

      await definitions.put(name, agentBodyOf(held?.body, settings));
    },
  };
}

/** The ports of the `lore/pack` check: GitHub to read the pull request and write the check run, and nothing of the floor. */
export function repoPackCheckDeps(
  pool: Pool,
  env: Env = process.env,
): RepoPackCheckDeps {
  const github = new PlatformGitHub(env, new PgGithubInstallations(pool));

  return {
    headOf: async (repo, pullNumber) =>
      (await github.get(repo, pullNumber))?.headSha ?? null,
    changedPaths: (repo, pullNumber) => github.listFiles(repo, pullNumber),
    reader: githubPackReader(pool, env),
    below: () => layersBelowRepositories(pool, env),
    loreValues: env,
    upsertCheckRun: (repo, input) => github.upsertCheckRun(repo, input),
  };
}

/** What Lore ships with the organisation pack's head over it, when the install reads one. */
async function layersBelowRepositories(pool: Pool, env: Env) {
  const shipped = await shippedCatalog();
  const config = packConfig(env);

  if (!config) {
    return shipped;
  }
  const pack = await fetchPack(githubPackReader(pool, env), config);

  return layersBelow(shipped, packOverlay({ files: pack.files, shipped, env }));
}

function githubPackReader(pool: Pool, env: Env): PackReader {
  const github = new PlatformGitHub(env, new PgGithubInstallations(pool));

  return {
    headCommit: async (repo, ref) =>
      github.branchHeadSha(repo, ref ?? (await github.getDefaultBranch(repo))),
    tree: (repo, commit) => github.listTree(repo, commit),
    fileText: async (repo, path, commit) => {
      const text = await github.getFileContent(repo, path, commit);

      enforceTrue(
        text !== null,
        Error,
        `${repo}: cannot read ${path} at ${commit}`,
      );

      return text;
    },
  };
}

export async function shippedCatalog() {
  const files = await readFloorPipelineFiles();

  return {
    pipelines: files.map((file) => readPipelineFile(file.text).line?.id ?? ""),
    agents: shippedFloorAgents(),
    skills: new Map(loadSkillDefaults().map((skill) => [skill.name, skill])),
  };
}

/** Lore's own file of a shipped line, its agents left out: an agent the pack dropped is put back on its own. */
async function shippedPipeline(name: string, env: Env) {
  const pipelines = (await readFloorPipelineFiles()).map((file) =>
    pipelineOfText(file.text, env),
  );
  const pipeline = pipelines.find((shipped) => shipped.line?.id === name);

  enforceTrue(pipeline, Error, `Lore ships no line ${name}`);

  return { ...pipeline, agentDefinitions: [] };
}

/** The view of a repository's pack tab, read through the real ports. */
export function readProductionRepoPack(
  pool: Pool,
  repo: string,
  env: Env = process.env,
): Promise<RepoPackView> {
  const floor = floorAgentDefs(env);
  const shipped = shippedVariants(env);

  return readRepoPack(
    {
      syncs: new PgRepoPackSyncs(pool),
      layers: (name) => floor.layers(name),
      shipped: () => shipped,
      packSync: async () => (packConfig(env) ? readPackSync(pool) : null),
      baseImage: async (name) =>
        baseImageOf(await new PgSettings(pool).rawSettings(name)),
      host: githubHost(),
    },
    repo,
  );
}

function shippedVariants(env: Env): ReadonlyMap<string, Variant> {
  return new Map(
    [...shippedFloorAgents()].map(([name, settings]) => [
      name,
      shippedVariantOf(settingsWithEnvironment(settings, env)),
    ]),
  );
}

function shippedVariantOf(settings: FloorAgentSettings): Variant {
  return {
    model: settings.model,
    modelFallback: settings.model_fallback,
    image: settings.image,
    timeoutMinutes: settings.timeout_minutes,
    prompt: settings.prompt ?? undefined,
    config: settings.config,
  };
}
