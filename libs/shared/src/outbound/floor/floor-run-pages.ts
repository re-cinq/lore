// Reading the floor's run list past its first page: one call answers one page (50 runs unless asked otherwise), so whoever must see every run that matches follows the cursor through here.
import type { RunFilter, RunsApi, RunView } from "@re-cinq/floor-client";
import { enforceTrue } from "../../lib/enforce.js";

export type RunLister = Pick<RunsApi, "list">;

/** A safety net, not a size a real list reaches: a floor that kept handing out new cursors would otherwise hold its caller forever. */
export const MAX_RUN_PAGES = 100;

export interface RunPagesAsk {
  /** Runs per page; the floor's own default when left out. */
  limit?: number;
  /** Pages read before the walk gives up; MAX_RUN_PAGES when left out, `Infinity` for a caller that must see every run whatever the cost. */
  maxPages?: number;
}

/** How a walk ended: `truncated` when it stopped before the end of the list, because of the page cap or a cursor it had already followed, so what it read is not the whole list. */
export interface RunWalk {
  truncated: boolean;
}

/** Thrown by a read that answers as if it saw the whole list when the walk stopped short of its end: a partial list must not pass for a complete one. */
export class FloorRunsTruncated extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FloorRunsTruncated";
  }
}

/** Hands each page of the runs matching the filter, newest first, to `take` until it answers true. The walk also ends at a missing cursor or an empty page, which is the list's end, and at a cursor it already followed or the page cap, which it reports as truncated. */
export async function walkFloorRuns(
  runs: RunLister,
  filter: RunFilter,
  take: (page: RunView[]) => boolean,
  ask: RunPagesAsk = {},
): Promise<RunWalk> {
  const maxPages = ask.maxPages ?? MAX_RUN_PAGES;
  const walk: Walk = { runs, filter, take, ask, followed: new Set() };
  let cursor: string | undefined;

  for (let page = 1; page <= maxPages; page++) {
    const step = await pageAfter(walk, cursor);

    if ("ended" in step) {
      return step.ended;
    }
    cursor = step.next;
    walk.followed.add(cursor);
  }

  return cappedWalk(filter, maxPages);
}

type Step = { next: string } | { ended: RunWalk };

const LIST_END: Step = { ended: { truncated: false } };

interface Walk {
  runs: RunLister;
  filter: RunFilter;
  take: (page: RunView[]) => boolean;
  ask: RunPagesAsk;
  followed: Set<string>;
}

/** Reads the page at `cursor` and answers the cursor of the next page to read, or how the walk ended. */
async function pageAfter(
  walk: Walk,
  cursor: string | undefined,
): Promise<Step> {
  const listed = await walk.runs.list(walk.filter, pageOf(walk.ask, cursor));

  return walk.take(listed.items) ? LIST_END : stepAfter(listed, walk);
}

function pageOf(ask: RunPagesAsk, cursor: string | undefined) {
  return {
    ...(ask.limit !== undefined ? { limit: ask.limit } : {}),
    ...(cursor !== undefined ? { cursor } : {}),
  };
}

/** A cursor the walk already followed ends it too, but the pages it would have led to were never read, so the walk is truncated, not complete. */
function stepAfter(
  listed: Awaited<ReturnType<RunLister["list"]>>,
  walk: Walk,
): Step {
  const next = listed.nextCursor;

  if (!next || listed.items.length === 0) {
    return LIST_END;
  }

  if (walk.followed.has(next)) {
    return {
      ended: truncatedWalk(walk.filter, `at cursor ${next}, already followed`),
    };
  }

  return { next };
}

function cappedWalk(filter: RunFilter, maxPages: number): RunWalk {
  return truncatedWalk(
    filter,
    `after ${maxPages} pages; later pages were not read`,
  );
}

function truncatedWalk(filter: RunFilter, why: string): RunWalk {
  console.warn(
    `[floor] stopped reading runs for ${JSON.stringify(filter)} ${why}`,
  );

  return { truncated: true };
}

/** Every run matching the filter, over all its pages; throws FloorRunsTruncated when the walk stopped short of the list's end. */
export async function everyFloorRun(
  runs: RunLister,
  filter: RunFilter,
  ask: RunPagesAsk = {},
): Promise<RunView[]> {
  const found: RunView[] = [];
  const walk = await walkFloorRuns(
    runs,
    filter,
    (page) => {
      found.push(...page);

      return false;
    },
    ask,
  );

  enforceTrue(!walk.truncated, FloorRunsTruncated, readToEndRefusal(filter));

  return found;
}

/** The first run matching both the filter and `wanted`, reading no further page than the one it is on; null only when the whole list was read without it, FloorRunsTruncated when the walk stopped short of the list's end first. */
export async function findFloorRun(
  runs: RunLister,
  filter: RunFilter,
  wanted: (run: RunView) => boolean,
): Promise<RunView | null> {
  const found: RunView[] = [];
  const walk = await walkFloorRuns(runs, filter, (page) => {
    found.push(...page.filter(wanted).slice(0, 1));

    return found.length > 0;
  });

  enforceTrue(!walk.truncated, FloorRunsTruncated, readToEndRefusal(filter));

  return found.at(0) ?? null;
}

function readToEndRefusal(filter: RunFilter): string {
  return `the floor's run list for ${JSON.stringify(filter)} was not read to its end`;
}

/** A run the floor has not finished: queued, running or parked on a station. */
export function isOpen(run: RunView): boolean {
  return run.finishedAt === null;
}
