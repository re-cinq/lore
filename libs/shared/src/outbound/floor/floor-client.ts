// The external floor (re-cinq/floor), reached the only way anything outside it may: its typed HTTP client.
import {
  createFloorClient,
  serviceToken,
  type FloorClient,
  type RunView,
  type StartRun,
  type StartedRun,
} from "@re-cinq/floor-client";
import { enforceTrue } from "../../lib/enforce.js";
import {
  RunStartRefusal,
  withRunStarts,
  type RunStartStore,
} from "./run-starts.js";
import {
  MirrorRefusal,
  withMirrorRefusal,
  type MirrorOwnerOf,
} from "./mirror-refusal.js";

export type { RunView, StartRun, StartedRun };
export { FloorProblem, isFloorProblem } from "@re-cinq/floor-client";

export type FloorEnv = Partial<
  Record<"FLOOR_API_URL" | "FLOOR_SERVICE_TOKEN", string>
>;

/** False on a deployment that was given no floor, so a caller can leave its floor work unstarted instead of throwing at boot. */
export function floorConfigured(env: FloorEnv = process.env): boolean {
  return Boolean(env.FLOOR_API_URL && env.FLOOR_SERVICE_TOKEN);
}

export function floorClientFrom(env: FloorEnv): FloorClient {
  enforceTrue(
    env.FLOOR_API_URL && env.FLOOR_SERVICE_TOKEN,
    Error,
    "FLOOR_API_URL and FLOOR_SERVICE_TOKEN must both be set to reach the floor",
  );

  return createFloorClient({
    url: env.FLOOR_API_URL,
    token: serviceToken(env.FLOOR_SERVICE_TOKEN),
  });
}

let client: FloorClient | undefined;
let mirrorOwnerOf: MirrorOwnerOf | null = null;
let runStartStore: RunStartStore | null = null;

/** Where this process keeps how each run started: the process that owns a database hands its store in at boot. */
export function useRunStarts(store: RunStartStore | null): void {
  runStartStore = store;
}

const runStartsNow: RunStartStore = {
  githubRepoIdOf: (repo) => storeNow().githubRepoIdOf(repo),
  record: (row) => storeNow().record(row),
};

function storeNow(): RunStartStore {
  enforceTrue(
    runStartStore,
    RunStartRefusal,
    "no run start store was given to this process: the floor starts nothing until it has one",
  );

  return runStartStore;
}

/** How this process learns which repo publishes to a given one: the process that owns a database hands its settings in at boot, since this package opens no pool. */
export function useMirrorOwner(ownerOf: MirrorOwnerOf | null): void {
  mirrorOwnerOf = ownerOf;
}

const mirrorOwnerNow: MirrorOwnerOf = (repo) => {
  enforceTrue(
    mirrorOwnerOf,
    MirrorRefusal,
    "no mirror lookup was given to this process: the floor starts nothing until it has one",
  );

  return mirrorOwnerOf(repo);
};

/** The one floor client a line is started through: it refuses a start for a repo that is another repo's public mirror. */
export function floorClient(): FloorClient {
  client ??= guardedFloorClient(process.env);

  return client;
}

/** Builds a floor client from `env` with the run-start record and mirror refusal applied. */
export function guardedFloorClient(env: FloorEnv): FloorClient {
  return withMirrorRefusal(
    withRunStarts(floorClientFrom(env), runStartsNow),
    mirrorOwnerNow,
  );
}

/** The floor, or null on a deployment that was given none: for a read that simply has nothing to add there. */
export function floorIfConfigured(): FloorClient | null {
  return floorConfigured() ? floorClient() : null;
}
