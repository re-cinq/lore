// Every run Lore starts on the floor records why and by whom, so a credential request can later be decided by the run's starter (FR-215).
import type {
  FloorClient,
  Item,
  StartedRun,
  StartRun,
} from "@re-cinq/floor-client";
import type { RunStart } from "../../domain/models/run-start.js";
import { enforceTrue } from "../../lib/enforce.js";
import { loreRepoOf } from "./floor-items.js";

export const STARTED_BY_ITEM = "started_by";

export type RunStartRow = Pick<
  RunStart,
  "runId" | "startKind" | "actorGithubId" | "githubRepoId"
>;

/** Where run starts are kept: the process that owns a database implements it over `lore.run_starts` and `lore.repos`. */
export interface RunStartStore {
  githubRepoIdOf(repo: string): Promise<number>;
  record(row: RunStartRow): Promise<void>;
}

/** Thrown for a start that does not say how it began, before the floor sees it; asking again changes nothing. */
export class RunStartRefusal extends Error {
  readonly maxAttempts = 1;
}

type StartedBy = Pick<RunStartRow, "startKind" | "actorGithubId">;

const PERSON = /^person:(\d+)$/;
const EVENT = /^event:(\d*)$/;

export function withRunStarts(
  client: FloorClient,
  store: RunStartStore,
): FloorClient {
  return {
    ...client,
    lines: {
      ...client.lines,
      start: (lineId, starting) =>
        startWithRecordedOrigin(client, store, lineId, starting),
    },
  };
}

async function startWithRecordedOrigin(
  client: FloorClient,
  store: RunStartStore,
  lineId: string,
  starting: StartRun,
): Promise<StartedRun> {
  const startedBy = startedByOf(starting);
  const githubRepoId = await store.githubRepoIdOf(
    loreRepoOf(starting.repo ?? null),
  );
  const started = await client.lines.start(lineId, starting);

  if (!started.joined) {
    await recordCreated(
      store,
      { runId: started.run.id, ...startedBy, githubRepoId },
      lineId,
    );
  }

  return started;
}

/** Records the start of a run this call created; when that throws, the error is thrown on unchanged, and names the run for `unrecordedRunOf`. */
async function recordCreated(
  store: RunStartStore,
  row: RunStartRow,
  lineId: string,
): Promise<void> {
  try {
    await store.record(row);
  } catch (error) {
    rememberUnrecorded(error, { runId: row.runId, lineId });
    throw error;
  }
}

export interface UnrecordedRun {
  runId: string;
  lineId: string;
}

/** The run a start created whose record then failed, by the error that record threw; the error itself is thrown on unchanged. */
const UNRECORDED = new WeakMap<object, UnrecordedRun>();

function rememberUnrecorded(error: unknown, run: UnrecordedRun): void {
  if (typeof error === "object" && error !== null) {
    UNRECORDED.set(error, run);
  }
}

/** The run that was created on the floor but whose start could not be recorded, for the error `lines.start` threw for it; undefined for any other error. The outside service's line start cancels such a run; Lore's own lines leave it as before. */
export function unrecordedRunOf(error: unknown): UnrecordedRun | undefined {
  return typeof error === "object" && error !== null
    ? UNRECORDED.get(error)
    : undefined;
}

function startedByOf(starting: StartRun): StartedBy {
  const startItems: Partial<Record<string, Item>> = starting.startItems;
  const startedByItem = startItems[STARTED_BY_ITEM];
  const parsed =
    startedByItem?.kind === "value" ? parseStartedBy(startedByItem.ref) : null;

  enforceTrue(
    parsed,
    RunStartRefusal,
    `a run start carries a ${STARTED_BY_ITEM} item: person:<id>, event:<id>, event: or schedule`,
  );

  return parsed;
}

/** `person:<id>`, `event:<id>`, `event:` or `schedule`; anything else is not a start this module can record. */
export function parseStartedBy(value: string): StartedBy | null {
  const person = PERSON.exec(value);
  const event = EVENT.exec(value);

  if (person) {
    return { startKind: "person", actorGithubId: Number(person[1]) };
  }

  if (event) {
    return {
      startKind: "event",
      actorGithubId: event[1] ? Number(event[1]) : null,
    };
  }

  return value === "schedule"
    ? { startKind: "schedule", actorGithubId: null }
    : null;
}
