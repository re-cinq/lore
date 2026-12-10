// The requests of one batch read of pushed items: the first chunk of ids alone, the rest in lanes, a chunk that is too much for one request split into halves, and no request once the read has ended.

import type { StoredContent } from "../../domain/utopia/read-shapes.js";
import { UtopiaError } from "./utopia-client.js";

/** How many ids one `by-external-ids` request asks for at most: Utopia takes 500, but reads every item before it answers, and fewer keep a request within its wait. */
export const BATCH_IDS = 200;

/** How many requests of one batch read are in flight at most, once its first request was answered: a file two thousand tests cover has some twelve thousand `.lines` items, sixty requests that took twenty seconds one after the other. */
export const BATCH_LANES = 8;

/** The fewest ids a request that timed out is split into halves from: a request of no more ids that times out throws. A request Utopia refuses as too large (413) is split down to one id. */
export const BATCH_FLOOR = 25;

/** Why a batch request got no documents: this Utopia has no batch route (405), or the route refused this source (404: an old router's answer to an unknown route, or a source the base does not hold or cannot read). */
export type NoBatch = "no route" | "refused";

/** Why one batch read sends no further request: Utopia batched nothing, or a request threw for good. */
export interface Stop {
  why: NoBatch | "threw" | null;
}

export type BatchAsk = (ids: string[]) => Promise<StoredContent[] | NoBatch>;

export type Keep = (documents: StoredContent[]) => void;

/** The requests of one batch read and what ends them. */
export interface Asking {
  ask: BatchAsk;
  stop: Stop;
}

/** The first chunk alone, then the rest in {@link BATCH_LANES} lanes at the size the first was read at. */
export async function firstThenLanes(
  { ask, stop }: Asking,
  ids: string[],
  keep: Keep,
): Promise<number | NoBatch> {
  const first = await readAll(ask, ids.slice(0, BATCH_IDS), keep, {
    size: BATCH_IDS,
    stop,
  });

  return typeof first === "string"
    ? first
    : readAll(ask, ids.slice(BATCH_IDS), keep, {
        size: first,
        lanes: BATCH_LANES,
        stop,
      });
}

/** Reads the ids chunk after chunk in `lanes` lanes, each taking the next chunk once its own is answered: `size` ids at first and, once a chunk had to be split, as many as the split found to work, each answer kept as it arrives. No lane takes another chunk once `stop` says why: one found no route or threw. Answers the size the read ends at, or why Utopia batched nothing. */
async function readAll(
  ask: BatchAsk,
  ids: string[],
  keep: Keep,
  { size, lanes = 1, stop = { why: null } }: Lanes,
): Promise<number | NoBatch> {
  const progress: Progress = { at: 0, worked: size, stop };

  await Promise.all(
    Array.from({ length: lanes }, () => readLane(ask, ids, keep, progress)),
  );

  return stop.why === null || stop.why === "threw" ? progress.worked : stop.why;
}

interface Lanes {
  size: number;
  lanes?: number;
  /** Shared by every part of one batch read; a part read on its own, as the second half of a split chunk, has its own. */
  stop?: Stop;
}

/** What the lanes of one read share: the next id to ask, how many ids a request may hold, and why the read takes no more chunks. */
interface Progress {
  at: number;
  worked: number;
  stop: Stop;
}

async function readLane(
  ask: BatchAsk,
  ids: string[],
  keep: Keep,
  progress: Progress,
): Promise<void> {
  while (progress.at < ids.length && progress.stop.why === null) {
    const chunk = ids.slice(progress.at, progress.at + progress.worked);

    progress.at += chunk.length;
    const answered = await readChunk(ask, chunk, keep).catch(
      endedByThrow(progress.stop),
    );

    noteAnswer(progress, chunk.length, answered);
  }
}

/** Ends the read for every lane, and throws what the request threw; a read Utopia already batched nothing for keeps that answer, so its caller still reads the items one by one. */
function endedByThrow(stop: Stop) {
  return (failure: unknown): NoBatch => {
    stop.why ??= "threw";

    if (stop.why === "threw") {
      throw failure;
    }

    return stop.why;
  };
}

/** Why Utopia batched nothing ends the read; a chunk that had to be split leaves the size the split found to work. */
function noteAnswer(
  progress: Progress,
  asked: number,
  answered: number | NoBatch,
): void {
  if (typeof answered === "string") {
    progress.stop.why ??= answered;

    return;
  }
  progress.worked =
    answered < asked ? Math.min(progress.worked, answered) : progress.worked;
}

/** One chunk, its documents kept as soon as they are answered: how many ids a request may hold, the whole chunk unless it had to be split, or why Utopia batched nothing. A chunk that timed out or that Utopia refused as too large is asked again as two halves, one after the other, the second at the size the first was read at. */
async function readChunk(
  ask: BatchAsk,
  ids: string[],
  keep: Keep,
): Promise<number | NoBatch> {
  const answer = await ask(ids).catch((failure: unknown) =>
    splitWhenTooMuch(failure, ids),
  );

  if (answer === "split") {
    return inHalves(ask, ids, keep);
  }

  if (typeof answer === "string") {
    return answer;
  }
  keep(answer);

  return ids.length;
}

async function inHalves(
  ask: BatchAsk,
  ids: string[],
  keep: Keep,
): Promise<number | NoBatch> {
  const half = Math.ceil(ids.length / 2);
  const first = await readChunk(ask, ids.slice(0, half), keep);

  return typeof first === "string"
    ? first
    : readAll(ask, ids.slice(half), keep, { size: first });
}

/** "split" for a request whose failure {@link splits} it; anything else is thrown. */
function splitWhenTooMuch(failure: unknown, ids: string[]): "split" {
  if (!splits(failure, ids)) {
    throw failure;
  }

  return "split";
}

/** Whether a request that failed is asked again as two halves: one that timed out holding more than {@link BATCH_FLOOR} ids, or that Utopia refused as too large holding more than one. */
export function splits(failure: unknown, ids: string[]): boolean {
  return (
    (timedOut(failure) && ids.length > BATCH_FLOOR) ||
    (tooLarge(failure) && ids.length > 1)
  );
}

/** Utopia's answer to a batch whose documents together pass its budget. */
function tooLarge(failure: unknown): boolean {
  return failure instanceof UtopiaError && failure.status === 413;
}

/** What `AbortSignal.timeout` aborts a request with. */
function timedOut(failure: unknown): boolean {
  return failure instanceof Error && failure.name === "TimeoutError";
}
