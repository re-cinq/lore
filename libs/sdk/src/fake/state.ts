// What a fake Lore holds while it runs: the seed, opened up so the routes can change it.

import type { FilledSeed, LoopKey } from "./seed.js";
import { LOOP_KEYS } from "./seed.js";
import { enforceTrue } from "../lore-error.js";
import { refuse } from "./refusal.js";

type SeedRepo = FilledSeed["repos"][string];

export interface LoopState {
  enabled: boolean;
  paused: { reason: string; at: string } | null;
}

export interface RepoState extends Omit<
  SeedRepo,
  "loops" | "context" | "knowledge" | "team"
> {
  name: string;
  team: string | null;
  /** When the fake started holding the repository. */
  onboardedAt: string;
  context: string | null;
  /** Null for a repository the knowledge layer holds nothing of. */
  knowledge: NonNullable<SeedRepo["knowledge"]> | null;
  loops: Record<LoopKey, LoopState>;
}

export type StoredRun = FilledSeed["runs"][number] & {
  createdAt: string;
};

export interface StoredMemory {
  key: string;
  value: string;
  agent_id: string;
  version: number;
}

export interface FakeState {
  repos: Map<string, RepoState>;
  memories: StoredMemory[];
  runs: StoredRun[];
  blobs: FilledSeed["blobs"];
  login: string | null;
  organisation: NonNullable<FilledSeed["organisation"]>;
  /** The answers already taken, `run/visit/dedupeKey`, so a repeated one changes nothing. */
  answered: Set<string>;
  now: () => string;
  /** The next id of a kind the fake hands out: `run-3`, `episode-1`. */
  nextId: (kind: string) => string;
}

export function stateOf(seed: FilledSeed, now: () => string): FakeState {
  return {
    repos: new Map(
      Object.entries(seed.repos).map(([name, repo]) => [
        name,
        repoState(name, repo, now()),
      ]),
    ),
    memories: seed.memories.map((memory) => ({ ...memory, version: 1 })),
    runs: seed.runs.map((run) => seededRun(run, now())),
    blobs: structuredClone(seed.blobs),
    login: seed.login === undefined ? "lore[bot]" : seed.login,
    organisation: seed.organisation ?? [],
    answered: new Set(),
    now,
    nextId: counterFrom(new Set(seed.runs.map(({ id }) => id))),
  };
}

/** A run's bag starts as its start items, as on the floor; the seed's bag adds to them. */
function seededRun(run: FilledSeed["runs"][number], createdAt: string) {
  return {
    ...structuredClone(run),
    createdAt,
    bag: structuredClone({ ...run.startItems, ...run.bag }),
  };
}

/** Ids count up per kind and pass over the ones the seed already holds, so a started run never answers as a seeded one. */
function counterFrom(taken: Set<string>): FakeState["nextId"] {
  const counts = new Map<string, number>();

  return function nextId(kind): string {
    const next = (counts.get(kind) ?? 0) + 1;
    const id = `${kind}-${next}`;

    counts.set(kind, next);

    return taken.has(id) ? nextId(kind) : id;
  };
}

function repoState(name: string, repo: SeedRepo, at: string): RepoState {
  const loops = Object.fromEntries(
    LOOP_KEYS.map((key) => [key, loopState(repo.loops[key], at)]),
  ) as Record<LoopKey, LoopState>;

  return {
    ...structuredClone(repo),
    name,
    team: repo.team ?? null,
    onboardedAt: at,
    context: repo.context ?? null,
    knowledge: repo.knowledge ? structuredClone(repo.knowledge) : null,
    loops,
  };
}

function loopState(seeded: SeedRepo["loops"][LoopKey], at: string): LoopState {
  return {
    enabled: seeded?.enabled ?? false,
    paused: seeded?.paused === undefined ? null : { reason: seeded.paused, at },
  };
}

/** The repository `name`, which lore-api answers 404 for when it does not know it. */
export function repoIn(state: FakeState, name: string): RepoState {
  const repo = state.repos.get(name);

  enforceTrue(repo, refuse(404), `repository ${name} is not in the seed`);

  return repo;
}

/** The run `id`, which lore-api answers 404 for when the floor does not have it. */
export function runIn(state: FakeState, id: string): StoredRun {
  const run = state.runs.find((stored) => stored.id === id);

  enforceTrue(run, refuse(404), `run ${id} not found`);

  return run;
}
