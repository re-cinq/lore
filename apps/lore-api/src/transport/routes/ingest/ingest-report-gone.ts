import { selectPruneCandidates } from "@re-cinq/lore-shared";
import { graphless, type IngestDeltaDeps } from "./ingest-delta-deps.js";
import { testTreeAtHead } from "./ingest-ledger-prune.js";

/** The part of a default-branch test-report delta that says which test files went away. */
export interface GoneTestsDelta {
  commit: string;
  deleted?: string[];
  present?: string[];
  tracked?: string[];
  seq?: number;
  total?: number;
}

/** The test files a delta takes out of the graph and Utopia: the ones it names as deleted and, on a full ingest with a graph store, the ones the tree no longer holds that the graph lists. With no graph store a full ingest at the default branch's head keeps its `tree` with the part instead, and the worker that mirrors the part tombstones the test files Lore's ledger then holds that the tree leaves out, each guarded by the head. */
export async function goneTestFiles(
  deps: IngestDeltaDeps,
  repo: string,
  delta: GoneTestsDelta,
): Promise<{ deleted: string[]; tree?: string[] }> {
  if (graphless(deps)) {
    const tree = await testTreeAtHead(deps, repo, delta);

    return { deleted: delta.deleted ?? [], ...(tree ? { tree } : {}) };
  }
  const vanished = await vanishedTestFiles(deps, repo, delta.present ?? []);

  return { deleted: [...new Set([...(delta.deleted ?? []), ...vanished])] };
}

/** The graph's test files absent from the posted tree. Docs' fuse applies: a set that looks like a bad tree read (more than 2 files AND more than half of what the graph holds) prunes nothing and does not fail the ingest, and neither does an empty list. */
async function vanishedTestFiles(
  deps: IngestDeltaDeps,
  repo: string,
  present: string[],
): Promise<string[]> {
  if (present.length === 0) {
    return [];
  }
  const selection = selectPruneCandidates(
    await deps.listTests(repo),
    present,
    () => true,
  );

  if (selection.outcome === "ok") {
    return selection.candidates;
  }
  console.warn(`[ingest-delta] test-report ${repo}: ${refusalOf(selection)}`);

  return [];
}

function refusalOf(refused: {
  candidateCount: number;
  inScopeDocCount: number;
}): string {
  return `refusing to prune ${refused.candidateCount} of ${refused.inScopeDocCount} graph test files absent from the posted tree`;
}
