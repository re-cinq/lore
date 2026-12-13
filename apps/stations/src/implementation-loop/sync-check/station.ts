// Decides whether a loop branch needs the sync round, which brings it up to date. Once the branch has an open pull request, a conflict is the sync round's, and a branch behind main has main merged into it by GitHub itself here (a rebase would rewrite its trailered commits), whether or not a branch rule makes GitHub call it behind, so only a conflict costs a pod (specs/external-floor FR12.8b). Before a pull request exists, a branch lacking commits of main is sent to the round, so the ticket starts on current code.

import {
  defineStation,
  type Handle,
  type RunningStation,
} from "@re-cinq/floor-station";
import { parseGitRef } from "@re-cinq/lore-shared/floor/floor-items.js";
import { errorMessage } from "@re-cinq/lore-shared/lib/error-classify.js";
import type {
  BranchUpdate,
  BranchUpdateMethod,
  Mergeability,
} from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { projectFor } from "../../outbound/project-boot.js";
import { openPullOn } from "../open-pull-on-branch.js";

/** The branch's open pull request as the station reads it once: what GitHub says of it, and the head a rebase must expect. */
export interface OpenPull extends Mergeability {
  number: number;
  headSha?: string;
}

export interface SyncCheckDeps {
  /** How many commits of the default branch the branch lacks; undefined when GitHub cannot compare them. */
  behindBy(repo: string, branch: string): Promise<number | undefined>;
  /** The open pull request on the branch with GitHub's mergeability, or null when it has none. */
  openPull(repo: string, branch: string): Promise<OpenPull | null>;
  /** Has GitHub bring the pull request up to date with its base by `method`, expecting the head the station read. */
  rebaseOnGitHub(
    repo: string,
    number: number,
    headSha: string | undefined,
    method: BranchUpdateMethod,
  ): Promise<BranchUpdate>;
}

const productionDeps: SyncCheckDeps = {
  behindBy: async (repo, branch) =>
    (await projectFor(repo)).repo.branchBehindBy(branch),
  openPull: async (repo, branch) => {
    const { pulls } = await projectFor(repo);
    const open = await openPullOn(pulls, branch);

    return open
      ? {
          number: open.number,
          headSha: open.headSha,
          ...(await pulls.getMergeability(open.number)),
        }
      : null;
  },
  rebaseOnGitHub: async (repo, number, headSha, method) =>
    headSha
      ? (await projectFor(repo)).pulls.updateBranch(number, headSha, method)
      : { updated: false, reason: "no head to expect" },
};

export function syncCheckHandle(deps: SyncCheckDeps): Handle {
  return async ({ needs }) => {
    const { repo, branch } = parseGitRef(needs.target);

    try {
      const pull = await deps.openPull(repo, branch);

      return pull
        ? await pullVerdict(pull, await deps.behindBy(repo, branch), () =>
            deps.rebaseOnGitHub(repo, pull.number, pull.headSha, "MERGE"),
          )
        : branchVerdict(await deps.behindBy(repo, branch), branch);
    } catch (err) {
      return { outcome: "failed", error: errorMessage(err) };
    }
  };
}

/** A conflict is the sync round's; a clean pull request behind main, whether or not GitHub calls it behind, is GitHub's to update by merging main in, `rebased` so the line waits for the new build, and the round's only when GitHub refuses. */
async function pullVerdict(
  { mergeable, state }: OpenPull,
  behindBy: number | undefined,
  rebase: () => Promise<BranchUpdate>,
): Promise<{ outcome: string; error?: string }> {
  if (mergeable === false) {
    return { outcome: "changes_requested" };
  }

  if (state !== "behind" && !behindBy) {
    return { outcome: "success" };
  }
  const rebased = await rebase();

  return rebased.updated
    ? { outcome: "rebased" }
    : {
        outcome: "changes_requested",
        error: `GitHub could not merge main into it: ${rebased.reason}`,
      };
}

function branchVerdict(behindBy: number | undefined, branch: string) {
  if (behindBy === undefined) {
    return {
      outcome: "failed",
      error: `could not compare ${branch} with the default branch`,
    };
  }

  return { outcome: behindBy === 0 ? "success" : "changes_requested" };
}

export function startSyncCheckStation(): RunningStation {
  return defineStation("loop-sync-check", syncCheckHandle(productionDeps));
}
