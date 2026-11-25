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
    await store.record({ runId: started.run.id, ...startedBy, githubRepoId });
  }

  return started;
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
