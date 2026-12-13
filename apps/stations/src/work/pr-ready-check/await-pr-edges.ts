// Which outcomes a line version's `await-pr` station routes: a run started on an older version of the line knows only the outcomes that version had.

import type { floorClient } from "@re-cinq/lore-shared/floor/floor-client.js";

const PR_NODE = "await-pr";

type LineReads = Pick<ReturnType<typeof floorClient>["lines"], "version">;

interface LineVersionRef {
  lineId: string;
  lineHash: string;
}

/** The outcomes `await-pr` has an edge for in the run's line version. */
export type AwaitPrEdges = (run: LineVersionRef) => Promise<Set<string>>;

/** Reads each line version once per reader, so a sweep asks the floor once per version. */
export function awaitPrEdgesReader(lines: LineReads): AwaitPrEdges {
  const reads = new Map<string, Promise<Set<string>>>();

  return (run) => {
    const key = `${run.lineId}@${run.lineHash}`;
    const read = reads.get(key) ?? outcomesOf(lines, run);

    reads.set(key, read);

    return read;
  };
}

async function outcomesOf(
  lines: LineReads,
  { lineId, lineHash }: LineVersionRef,
): Promise<Set<string>> {
  const version = await lines.version(lineId, lineHash);
  const edges = version?.body.edges ?? [];

  return new Set(
    edges.filter((edge) => edge.from === PR_NODE).map((edge) => edge.on),
  );
}
