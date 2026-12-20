import { isDeepStrictEqual } from "node:util";
import {
  agentFileOf,
  settingsWithEnvironment,
  type Pipeline,
  type Put,
} from "@re-cinq/floor-pipeline";
import { PackSyncStateSchema, type PackSyncState } from "@re-cinq/lore-shared";
import type { FloorAgentSettings } from "@re-cinq/lore-shared/project/agents/pipeline-agents.js";
import type { FetchedPack } from "./fetch-pack.js";
import type { PackConfig } from "@re-cinq/lore-shared/pack-config.js";
import {
  packReleaseCheck,
  withAnsweredStationRefusal,
  withReleaseRefusal,
} from "./pack-release.js";
import { archivedUnlessBusy } from "./archived-unless-busy.js";
import { droppedBy } from "./pack-dropped.js";
import { putSkills, type SkillPorts } from "./apply-skills.js";
import {
  packOverlay,
  type PackOverlay,
  type ShippedCatalog,
} from "./pack-loader.js";

export interface PackDeps extends SkillPorts {
  /** Null when the install has no pack. */
  config: PackConfig | null;
  env: Record<string, string | undefined>;
  /** The Lore release this install runs (LORE_RELEASE), or null when it deploys by commit. */
  loreRelease(): Promise<string | null>;
  now(): Date;
  fetch(): Promise<FetchedPack>;
  shipped(): Promise<ShippedCatalog>;
  /** The org default the floor holds for the agent, or null. */
  floorAgent(name: string): Promise<FloorAgentSettings | null>;
  /** Writes the org default only: a repository's variant of the agent stays. */
  putAgent(name: string, settings: FloorAgentSettings): Promise<void>;
  importPipeline(pipeline: Pipeline): Promise<Put[]>;
  archivePipeline(name: string): Promise<void>;
  /** Puts Lore's own file of a shipped line back on the floor. */
  putShippedPipeline(name: string): Promise<void>;
  readSync(): Promise<PackSyncState | null>;
  writeSync(state: PackSyncState): Promise<void>;
}

export type PackApplyResult =
  | { status: "unconfigured" }
  | { status: "applied"; commit: string; changed: string[] }
  | { status: "failed"; error: string };

/** Never throws: a pack that cannot be read, or a floor that refuses, is recorded in `pack.sync` and the floor keeps what it holds. An unreachable pack is not an empty one, so nothing is archived or reverted on a failure. */
export async function applyPack(deps: PackDeps): Promise<PackApplyResult> {
  if (!deps.config) {
    return { status: "unconfigured" };
  }
  const previous = await deps.readSync();

  try {
    return await applyFetched(deps, deps.config, previous);
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : String(cause);

    await deps.writeSync({
      ...(previous ?? firstSync(deps.config)),
      error,
      error_at: deps.now().toISOString(),
    });

    return { status: "failed", error };
  }
}

const NO_ERROR = { error: null, error_at: null };

function firstSync(config: PackConfig): PackSyncState {
  return PackSyncStateSchema.parse({
    repo: config.repo,
    ref: config.ref ?? null,
    commit: null,
    applied_at: null,
    agent_count: 0,
    line_count: 0,
    extra_count: 0,
    refused_files: [],
    agents: [],
    pipelines: [],
    ...NO_ERROR,
  });
}

async function applyFetched(
  deps: PackDeps,
  config: PackConfig,
  previous: PackSyncState | null,
): Promise<PackApplyResult> {
  const pack = await deps.fetch();
  const shipped = await deps.shipped();
  const overlay = await releaseCheckedOverlay(deps, pack, shipped);
  const { changed, dropped } = await applyOverlay(deps, {
    overlay,
    shipped,
    dropped: droppedBy(overlay, previous),
  });

  await deps.writeSync(
    syncStateOf(deps, { config, pack, overlay, dropped }, previous),
  );

  return { status: "applied", commit: pack.commit, changed };
}

type Drop = ReturnType<typeof droppedBy>;

/** Puts what the pack holds and takes away what it dropped. A line still busy is kept, so it stays listed and the next sync tries again. */
async function applyOverlay(
  deps: PackDeps,
  plan: { overlay: PackOverlay; shipped: ShippedCatalog; dropped: Drop },
): Promise<{ changed: string[]; dropped: Drop }> {
  const { overlay, shipped, dropped } = plan;
  const put = [
    ...(await putAgents(deps, overlay, dropped.agents, shipped)),
    ...(await importPipelines(deps, overlay.pipelines)),
  ];
  const lines = await dropPipelines(deps, dropped.pipelines, shipped);
  const skills = await putSkills(deps, overlay, dropped.skills, shipped);

  return {
    changed: [...put, ...lines.changed, ...skills],
    dropped: {
      ...dropped,
      keptPipelines: [...dropped.keptPipelines, ...lines.busy],
    },
  };
}

async function releaseCheckedOverlay(
  deps: PackDeps,
  pack: FetchedPack,
  shipped: ShippedCatalog,
): Promise<PackOverlay> {
  const overlay = packOverlay({ files: pack.files, shipped, env: deps.env });
  const manifest = pack.files.find((file) => file.path === "lore-pack.yaml");
  const check = packReleaseCheck(manifest?.text, await deps.loreRelease());

  if (check.verdict === "unverified") {
    console.warn(`[lore-api] pack: ${check.reason}`);
  }

  return withAnsweredStationRefusal(
    withReleaseRefusal(overlay, check, pack.files),
    pack.files,
  );
}

/** The pack's agents, then the shipped definition of each agent the pack no longer sets, as `agent/<name>` for each put. */
async function putAgents(
  deps: PackDeps,
  overlay: PackOverlay,
  reverted: string[],
  shipped: ShippedCatalog,
): Promise<string[]> {
  const set = [...overlay.agents].map(
    ([name, agent]) => [name, agent.settings] as const,
  );
  const changed: string[] = [];

  for (const [name, settings] of [
    ...set,
    ...shippedAgents(deps, reverted, shipped),
  ]) {
    if (await putIfDiffers(deps, name, settings)) {
      changed.push(`agent/${name}`);
    }
  }

  return changed;
}

function shippedAgents(
  deps: PackDeps,
  names: string[],
  shipped: ShippedCatalog,
) {
  return names.flatMap((name) => {
    const settings = shipped.agents.get(name);

    return settings
      ? [[name, settingsWithEnvironment(settings, deps.env)] as const]
      : [];
  });
}

async function importPipelines(
  deps: PackDeps,
  pipelines: Pipeline[],
): Promise<string[]> {
  const puts = await Promise.all(
    pipelines.map((pipeline) => deps.importPipeline(pipeline)),
  );

  return puts
    .flat()
    .filter((put) => put.changed)
    .map((put) => `${put.kind}/${put.id}`);
}

interface DroppedPipelines {
  changed: string[];
  /** Lines the floor would not archive for their open runs. */
  busy: string[];
}

async function dropPipelines(
  deps: PackDeps,
  names: string[],
  shipped: ShippedCatalog,
): Promise<DroppedPipelines> {
  const drops = await Promise.all(
    names.map(async (name) => ({
      name,
      change: await dropPipeline(deps, name, shipped),
    })),
  );

  return {
    changed: drops.flatMap(({ change }) => change ?? []),
    busy: drops.filter(({ change }) => change === null).map(({ name }) => name),
  };
}

/** A line Lore ships goes back to Lore's own file; a line only the pack had is archived. Null when the floor refuses for the line's open runs. */
async function dropPipeline(
  deps: PackDeps,
  name: string,
  shipped: ShippedCatalog,
): Promise<string | null> {
  if (shipped.pipelines.includes(name)) {
    await deps.putShippedPipeline(name);

    return `shipped/${name}`;
  }

  return (await archivedUnlessBusy(() => deps.archivePipeline(name)))
    ? `archived/${name}`
    : null;
}

interface Applied {
  config: PackConfig;
  pack: FetchedPack;
  overlay: PackOverlay;
  dropped: Drop;
}

function syncStateOf(
  deps: PackDeps,
  applied: Applied,
  previous: PackSyncState | null,
): PackSyncState {
  const { config, pack, overlay } = applied;

  return {
    repo: config.repo,
    ref: config.ref ?? null,
    commit: pack.commit,
    applied_at: deps.now().toISOString(),
    agent_count: overlay.counts.agents,
    line_count: overlay.counts.pipelines,
    extra_count: overlay.counts.extensions,
    refused_files: overlay.refused,
    ...namesOf(applied, previous),
    skill_count: overlay.counts.skills,
    ...NO_ERROR,
  };
}

function namesOf(
  { pack, overlay, dropped }: Applied,
  previous: PackSyncState | null,
) {
  return {
    agents: [...overlay.agents.keys(), ...dropped.keptAgents].sort(),
    agent_files: agentFilesOf(pack, overlay, dropped, previous),
    pipelines: [...overlay.lineIds, ...dropped.keptPipelines].sort(),
    skills: [...overlay.skills.keys(), ...dropped.keptSkills].sort(),
  };
}

function agentFilesOf(
  pack: FetchedPack,
  overlay: PackOverlay,
  dropped: Drop,
  previous: PackSyncState | null,
): PackSyncState["agent_files"] {
  const kept = (previous?.agent_files ?? []).filter((file) =>
    dropped.keptAgents.includes(file.name),
  );
  const supplied = [...suppliedAgentFiles(pack, overlay)].map(
    ([name, path]) => ({ name, path }),
  );

  return [...supplied, ...kept].sort((left, right) =>
    left.name.localeCompare(right.name),
  );
}

/** The pack file that names each agent it supplies: the agent's own file wins over its `.extra.md`. */
function suppliedAgentFiles(pack: FetchedPack, overlay: PackOverlay) {
  const refused = new Set(overlay.refused.map((file) => file.path));
  const own = new Map<string, string>();
  const extra = new Map<string, string>();

  for (const { path } of pack.files) {
    const file = agentFileOf(path);

    if (file && overlay.agents.has(file.agent) && !refused.has(path)) {
      (file.isExtension ? extra : own).set(file.agent, path);
    }
  }

  return new Map([...extra, ...own]);
}

async function putIfDiffers(
  deps: PackDeps,
  name: string,
  settings: FloorAgentSettings,
): Promise<boolean> {
  const held = await deps.floorAgent(name);

  if (held && sameSettings(held, settings)) {
    return false;
  }
  await deps.putAgent(name, settings);

  return true;
}

// The settings a run reads. Prices are left out: the floor keeps them under other names, and an unchanged put is no new version anyway.
function sameSettings(
  held: FloorAgentSettings,
  wanted: FloorAgentSettings,
): boolean {
  return isDeepStrictEqual(runSettings(held), runSettings(wanted));
}

function runSettings({ prices: _prices, ...settings }: FloorAgentSettings) {
  return JSON.parse(JSON.stringify(settings)) as unknown;
}
