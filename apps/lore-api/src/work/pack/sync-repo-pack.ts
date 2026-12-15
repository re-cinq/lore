import type { Environment, Refusal } from "@re-cinq/floor-pipeline";
import type { LeaseBackend } from "@re-cinq/lore-shared/project/leases/lease-backends.js";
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
import {
  removeSkills,
  skillsLeftBehind,
  writeSkills,
  type SkillsLeftBehind,
} from "./sync-repo-skills.js";
import {
  floorStationIds,
  linesLeftBehind,
  removeLines,
  writeLines,
  type LinesLeftBehind,
  type RepoLinesFloor,
} from "./sync-repo-lines.js";
import {
  agentsLeftBehind,
  removeVariants,
  writeVariants,
  type AgentsLeftBehind,
  type VariantFloor,
} from "./sync-repo-variants.js";
import { repoPackOverlay, type RepoPackOverlay } from "./repo-pack-loader.js";
import { withFloorWideLines } from "./own-line-versions.js";

export interface RepoPackSyncDeps {
  now(): Date;
  reader: PackReader;
  /** What the layers below are now: Lore's build and the organisation pack's commit. */
  belowVersion(): Promise<string>;
  /** What Lore ships with the organisation pack over it. */
  below(): Promise<ShippedCatalog>;
  /** Lore's values a repository's agent file may name, filled in where it names them. */
  loreValues: Environment;
  floor: VariantFloor;
  /** The floor's lines, stations and agent definitions, where the repository's own lines go. */
  lines: RepoLinesFloor;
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

/** Applies a repository's `.lore/agents` files as its variants on the floor, its `.lore/skills` files as its own skill rows and its new `.lore/lines` as lines of its own on the floor, and stores what it applied. */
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
  const { overlay, refused } = await readOverlay(deps, held);
  const left = leftBehind(held.previous, overlay, refused);
  const plan = { deps, held, overlay, refused, left };
  // The row lists what the sync owns before any variant or skill is written: a write that fails afterwards must not leave one the row does not list, or a later removal of its file would never take it away.
  const removed = await removeLeft(plan);

  await deps.syncs.write(
    syncRowOf({ ...plan, blockedLines: removed.blockedLines }),
  );
  const written = await writeWanted(deps, held.repo, overlay);

  return {
    status: "applied",
    commit: held.commit,
    changed: [...written, ...removed.changed],
    refused,
  };
}

/** What the folder at the commit supplies over the layers below, and every file refused, whether the fetch or the loader refused it. */
async function readOverlay(deps: RepoPackSyncDeps, held: HeldSync) {
  const pack = await fetchRepoPackToLint(deps.reader, held.repo, held.commit);
  const overlay = await withFloorWideLines(
    deps.lines,
    repoPackOverlay({
      files: pack.files,
      below: await deps.below(),
      loreValues: deps.loreValues,
      floorStations: await floorStationIds(deps.lines, pack.files),
    }),
  );

  return { overlay, refused: refusedFilesOf(pack, overlay) };
}

async function removeLeft(
  plan: Omit<SyncRowInput, "blockedLines">,
): Promise<{ changed: string[]; blockedLines: string[] }> {
  const { deps, left, overlay } = plan;
  const repo = plan.held.repo;
  const lines = await removeLines(deps.lines, repo, left.lines, overlay);

  return {
    changed: [
      ...(await removeVariants(deps.floor, repo, left.agents.removed)),
      ...(await removeSkills(deps.skills, repo, left.skills.removed)),
      ...lines.changed,
    ],
    blockedLines: lines.blocked,
  };
}

async function writeWanted(
  deps: RepoPackSyncDeps,
  repo: string,
  overlay: RepoPackOverlay,
): Promise<string[]> {
  return [
    ...(await writeVariants(deps.floor, repo, overlay.agents)),
    ...(await writeSkills(deps.skills, repo, overlay.skills)),
    ...(await writeLines(deps.lines, repo, overlay)),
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

interface AllLeftBehind {
  agents: AgentsLeftBehind;
  skills: SkillsLeftBehind;
  lines: LinesLeftBehind;
}

function leftBehind(
  previous: RepoPackSync | null,
  overlay: RepoPackOverlay,
  refused: Refusal[],
): AllLeftBehind {
  return {
    agents: agentsLeftBehind(previous, overlay, refused),
    skills: skillsLeftBehind(previous, overlay, refused),
    lines: linesLeftBehind(previous, overlay, refused),
  };
}

interface SyncRowInput {
  deps: RepoPackSyncDeps;
  held: HeldSync;
  overlay: RepoPackOverlay;
  refused: Refusal[];
  /** What a refused file keeps listed: the agents and the skills as the last sync held them. */
  left: AllLeftBehind;
  /** Lines the floor would not archive for their open runs: listed again so the next sync tries again. */
  blockedLines: string[];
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
    lines: [
      ...overlay.lineIds,
      ...left.lines.kept,
      ...input.blockedLines,
    ].sort(),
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
