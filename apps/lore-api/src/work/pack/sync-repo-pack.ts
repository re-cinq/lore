import { isDeepStrictEqual } from "node:util";
import type { AgentSettings } from "@re-cinq/floor-client";
import type { Refusal } from "@re-cinq/floor-pipeline";
import type { LeaseBackend } from "@re-cinq/lore-shared/project/leases/lease-backends.js";
import type { FloorAgentDefs } from "@re-cinq/lore-shared/project/agents/agent-defs-floor.js";
import type { RepoPackSync } from "@re-cinq/lore-shared/models/repo-pack-sync.js";
import type { RepoSkillsPort } from "@re-cinq/lore-shared/project/skills/skill-defs-port.js";
import type { RepoPackSyncsPort } from "@re-cinq/lore-shared/project/repo-pack-syncs/repo-pack-syncs-port.js";
import {
  fetchRepoPackToLint,
  type FetchedRepoPack,
  type PackReader,
} from "./fetch-pack.js";
import type { ShippedCatalog } from "./pack-loader.js";
import { underLease, type Leased } from "./under-lease.js";
import { variantOf } from "./repo-agent-variant.js";
import {
  removeSkills,
  skillsLeftBehind,
  writeSkills,
  type SkillsLeftBehind,
} from "./sync-repo-skills.js";
import {
  agentOfRepoFile,
  repoPackOverlay,
  type RepoPackOverlay,
} from "./repo-pack-loader.js";

export interface RepoPackSyncDeps {
  now(): Date;
  reader: PackReader;
  /** What the layers below are now: Lore's build and the organisation pack's commit. */
  belowVersion(): Promise<string>;
  /** What Lore ships with the organisation pack over it. */
  below(): Promise<ShippedCatalog>;
  floor: Pick<FloorAgentDefs, "variantOf" | "replaceVariant">;
  /** The repository's own rows of the skills catalogue. */
  skills: RepoSkillsPort;
  syncs: RepoPackSyncsPort;
}

export type RepoPackSyncResult =
  | { status: "unchanged"; commit: string }
  | { status: "applied"; commit: string; changed: string[]; refused: Refusal[] }
  | { status: "failed"; error: string };

export type LeasedRepoPackSync = Leased<RepoPackSyncResult>;

/** One replica at a time syncs a repository: every replica gets the same push and ticks on its own schedule. */
export function syncRepoPackUnderLease(
  deps: RepoPackSyncDeps,
  lease: { leases: LeaseBackend; holder: string },
  repo: string,
): Promise<LeasedRepoPackSync> {
  return underLease(
    { ...lease, key: `repo-pack-sync:${repo.toLowerCase()}` },
    () => syncRepoPack(deps, repo),
  );
}

/** Applies a repository's `.lore/agents` files as its variants on the floor and its `.lore/skills` files as its own skill rows, and stores what it applied. */
export async function syncRepoPack(
  deps: RepoPackSyncDeps,
  repo: string,
): Promise<RepoPackSyncResult> {
  try {
    return await applyRepoPack(deps, repo);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    await deps.syncs.write(
      failedRowOf(await deps.syncs.read(repo), repo, {
        error: message,
        errorAt: deps.now(),
      }),
    );

    return { status: "failed", error: message };
  }
}

function failedRowOf(
  previous: RepoPackSync | null,
  repo: string,
  failure: { error: string; errorAt: Date },
): RepoPackSync {
  return { ...(previous ?? emptyRowOf(repo)), ...failure };
}

function emptyRowOf(repo: string): RepoPackSync {
  return {
    repo,
    commit: null,
    belowVersion: null,
    appliedAt: null,
    agents: [],
    skills: [],
    lines: [],
    refusedFiles: [],
    error: null,
    errorAt: null,
  };
}

interface HeldSync {
  repo: string;
  commit: string;
  belowVersion: string;
  previous: RepoPackSync | null;
}

async function applyRepoPack(
  deps: RepoPackSyncDeps,
  repo: string,
): Promise<RepoPackSyncResult> {
  const commit = await deps.reader.headCommit(repo, undefined);
  const [previous, belowVersion] = await Promise.all([
    deps.syncs.read(repo),
    deps.belowVersion(),
  ]);

  if (isUpToDate(previous, commit, belowVersion)) {
    return { status: "unchanged", commit };
  }

  return applyPackAt(deps, { repo, commit, belowVersion, previous });
}

async function applyPackAt(
  deps: RepoPackSyncDeps,
  held: HeldSync,
): Promise<RepoPackSyncResult> {
  const pack = await fetchRepoPackToLint(deps.reader, held.repo, held.commit);
  const overlay = repoPackOverlay({
    files: pack.files,
    below: await deps.below(),
  });
  const refused = refusedFilesOf(pack, overlay);
  const left = leftBehind(held.previous, overlay, refused);
  // The row lists what the sync owns before any variant or skill is written: a write that fails afterwards must not leave one the row does not list, or a later removal of its file would never take it away.
  const removed = await removeLeft(deps, held.repo, left);

  await deps.syncs.write(syncRowOf({ deps, held, overlay, refused, left }));

  return {
    status: "applied",
    commit: held.commit,
    changed: [...(await writeWanted(deps, held.repo, overlay)), ...removed],
    refused,
  };
}

async function removeLeft(
  deps: RepoPackSyncDeps,
  repo: string,
  left: AllLeftBehind,
): Promise<string[]> {
  return [
    ...(await removeVariants(deps.floor, repo, left.agents.removed)),
    ...(await removeSkills(deps.skills, repo, left.skills.removed)),
  ];
}

async function writeWanted(
  deps: RepoPackSyncDeps,
  repo: string,
  overlay: RepoPackOverlay,
): Promise<string[]> {
  return [
    ...(await writeVariants(deps.floor, repo, overlay.agents)),
    ...(await writeSkills(deps.skills, repo, overlay.skills)),
  ];
}

function isUpToDate(
  previous: RepoPackSync | null,
  commit: string,
  belowVersion: string,
): boolean {
  return (
    previous?.error === null &&
    previous.commit === commit &&
    previous.belowVersion === belowVersion
  );
}

async function writeVariants(
  floor: RepoPackSyncDeps["floor"],
  repo: string,
  agents: RepoPackOverlay["agents"],
): Promise<string[]> {
  const written = [...agents].filter(([, agent]) => agent.source !== "new");
  const changed: string[] = [];

  for (const [name, agent] of written) {
    if (await putIfDiffers(floor, repo, name, variantOf(agent))) {
      changed.push(`variant/${name}`);
    }
  }

  return changed;
}

async function putIfDiffers(
  floor: RepoPackSyncDeps["floor"],
  repo: string,
  name: string,
  wanted: Partial<AgentSettings>,
): Promise<boolean> {
  const held = await floor.variantOf(repo, name);

  if (isDeepStrictEqual(held ?? {}, wanted)) {
    return false;
  }

  await floor.replaceVariant(repo, name, wanted);

  return true;
}

interface AllLeftBehind {
  agents: LeftBehind;
  skills: SkillsLeftBehind;
}

function leftBehind(
  previous: RepoPackSync | null,
  overlay: RepoPackOverlay,
  refused: Refusal[],
): AllLeftBehind {
  return {
    agents: agentsLeftBehind(previous, overlay, refused),
    skills: skillsLeftBehind(previous, overlay, refused),
  };
}

interface LeftBehind {
  removed: string[];
  /** Variants whose file is refused now: they stay as they were. */
  kept: RepoPackSync["agents"];
}

/** Only an agent the last sync listed is ours to remove: a variant the row never listed was written by someone else. */
function agentsLeftBehind(
  previous: RepoPackSync | null,
  overlay: RepoPackOverlay,
  refused: Refusal[],
): LeftBehind {
  const refusedNames = new Set(
    refused.flatMap((file) => agentOfRepoFile(file.path) ?? []),
  );
  const absent = (previous?.agents ?? []).filter(
    (agent) => agent.source !== "new" && !overlay.agents.has(agent.name),
  );

  return {
    removed: absent
      .filter((agent) => !refusedNames.has(agent.name))
      .map((agent) => agent.name),
    kept: absent.filter((agent) => refusedNames.has(agent.name)),
  };
}

async function removeVariants(
  floor: RepoPackSyncDeps["floor"],
  repo: string,
  names: string[],
): Promise<string[]> {
  const removed: string[] = [];

  for (const name of names) {
    if ((await floor.variantOf(repo, name)) !== null) {
      await floor.replaceVariant(repo, name, {});
      removed.push(`removed-variant/${name}`);
    }
  }

  return removed;
}

interface SyncRowInput {
  deps: RepoPackSyncDeps;
  held: HeldSync;
  overlay: RepoPackOverlay;
  refused: Refusal[];
  /** What a refused file keeps listed: the agents and the skills as the last sync held them. */
  left: AllLeftBehind;
}

function syncRowOf(input: SyncRowInput): RepoPackSync {
  const { deps, overlay, left } = input;

  return {
    repo: input.held.repo,
    commit: input.held.commit,
    belowVersion: input.held.belowVersion,
    appliedAt: deps.now(),
    agents: agentsOf(overlay, left.agents.kept),
    skills: [...overlay.skills.keys(), ...left.skills.kept].sort(),
    lines: overlay.lineIds.toSorted(),
    refusedFiles: input.refused,
    error: null,
    errorAt: null,
  };
}

function refusedFilesOf(
  pack: FetchedRepoPack,
  overlay: RepoPackOverlay,
): Refusal[] {
  return [...pack.refused, ...overlay.refused].sort((left, right) =>
    left.path.localeCompare(right.path),
  );
}

function agentsOf(
  overlay: RepoPackOverlay,
  kept: RepoPackSync["agents"],
): RepoPackSync["agents"] {
  return [...overlay.agents]
    .map(([name, agent]): RepoPackSync["agents"][number] => ({
      name,
      source: agent.source,
      path: agent.path,
    }))
    .concat(kept)
    .sort((left, right) => left.name.localeCompare(right.name));
}
