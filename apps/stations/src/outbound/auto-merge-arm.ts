// Port for arming auto-merge outside a floor dispatch, wired at process boot so sweep stations stay isolated from floor-station layers.

import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";

export type AutoMergeStep =
  | { outcome: "success"; state: "armed" | "merged" }
  | { outcome: "failed"; reason: string };

export type AutoMergeArmer = (
  repo: string,
  prNumber: number,
) => Promise<AutoMergeStep>;

let armer: AutoMergeArmer | null = null;

/** Wires how this process arms auto-merge when a merged dependency unblocks a dependent PR. */
export function useAutoMergeArmer(next: AutoMergeArmer | null): void {
  armer = next;
}

/** Arms auto-merge for a repository's PR through the process's configured armer, failing when the merge step refuses. */
export async function armAutoMerge(
  repo: string,
  prNumber: number,
): Promise<void> {
  const step = await armer?.(repo, prNumber);
  const refusal = step?.outcome === "failed" ? step.reason : undefined;

  enforceTrue(refusal === undefined, Error, refusal ?? "");
}
