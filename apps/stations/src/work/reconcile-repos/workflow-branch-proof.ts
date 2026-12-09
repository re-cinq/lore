// Whether the workflow pull request's branch is Lore's own to delete and cut again (specs/machine-callers-own-credentials FR-678), and why a repository fails when it is not.
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  BranchExistsError,
  BranchMovedError,
} from "@re-cinq/lore-shared/project/lib/github-port.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import type { BranchRepo } from "@re-cinq/lore-shared/project/repo/ensure-branch.js";

export const WORKFLOW_PR_BRANCH = "lore/identity-token-workflow";

/** The pull requests with the branch as head that are Lore's own, and the open one among them. `loginKnown` is false where Lore's own login could not be established, and then none is Lore's. */
export interface BranchPulls {
  mine: PullRef[];
  open?: PullRef;
  loginKnown: boolean;
  /** The open pull requests on the branch that are not proven Lore's. */
  foreignOpen: PullRef[];
  /** A pull request is open on the branch while Lore's login is unknown: it may be Lore's own, and it is neither taken for it nor for somebody else's. */
  openUnproven: boolean;
}

/** Cutting an existing branch deletes it first (FR-551), so the branch is cut only when it is Lore's own: a pull request Lore opened has it as head, or it does not exist. */
export async function enforceOwnBranch(
  repo: Pick<BranchRepo, "branchExists">,
  pulls: BranchPulls,
): Promise<void> {
  enforceNoneForeign(pulls.foreignOpen);
  const proof = newest(pulls.mine);

  if (proof) {
    enforceTrue(
      proof.headSha,
      Error,
      `Lore's pull request #${proof.number} names no head commit, so the branch ${WORKFLOW_PR_BRANCH} cannot be shown to be as Lore left it and it is left alone`,
    );

    return;
  }
  const exists = await repo.branchExists(WORKFLOW_PR_BRANCH);

  enforceTrue(exists === false, Error, somebodyElses(pulls));
}

/** An open pull request that is not Lore's on the branch fails the repository before anything is touched, whatever Lore opened on it earlier. */
function enforceNoneForeign(foreignOpen: PullRef[]): void {
  const numbers = foreignOpen.map((pr) => `#${pr.number}`).join(", ");

  enforceTrue(
    foreignOpen.length === 0,
    Error,
    `the branch ${WORKFLOW_PR_BRANCH} is the head of an open pull request that is not Lore's (${numbers}), so it is left alone: close that pull request and delete or rename the branch, and the next pass opens the workflow pull request`,
  );
}

/** Why the repository fails. Where Lore's login is unknown the reason says so, because then Lore's own open pull request is not recognised either. */
function somebodyElses(pulls: BranchPulls): string {
  const reason = pulls.loginKnown
    ? "no pull request of Lore's has it as head"
    : "Lore's own login could not be established (GitHub did not say who the token Lore runs on is), so no pull request on it can be taken for Lore's";

  return `the branch ${WORKFLOW_PR_BRANCH} exists and ${reason}, so it is left alone: delete or rename it, and the next pass opens the workflow pull request`;
}

/** The pull request of Lore's that last had the branch as head: the one whose head commit the branch must still end at. */
export function newest(mine: PullRef[]): PullRef | undefined {
  return mine.reduce<PullRef | undefined>(
    (latest, pr) => (latest && latest.number > pr.number ? latest : pr),
    undefined,
  );
}

export function refusedCut(
  error: unknown,
  pulls: BranchPulls,
  proof: PullRef | undefined,
): unknown {
  if (error instanceof BranchExistsError) {
    return new Error(somebodyElses(pulls));
  }

  return error instanceof BranchMovedError && proof
    ? new Error(movedSince(proof))
    : error;
}

function movedSince(proof: PullRef): string {
  return `the branch ${WORKFLOW_PR_BRANCH} no longer ends at the commit Lore's pull request #${proof.number} left it at, so it is left alone: somebody changed it since. Delete or rename it, and the next pass opens the workflow pull request`;
}

/** A run that cut the branch and then failed before its pull request existed gives the branch up: with no pull request of Lore's on it, the next pass would take it for somebody else's and leave it alone for good. Only the branch this run created is deleted, never one it found. The failure is thrown as it was; where the delete fails too, both are named, because then the branch does stay behind. */
export async function abandoned(
  repo: { deleteBranch(branch: string): Promise<void> },
  failure: unknown,
): Promise<never> {
  const kept = await repo
    .deleteBranch(WORKFLOW_PR_BRANCH)
    .then(() => null)
    .catch((cleanup: unknown) => String(cleanup));

  if (kept === null) {
    throw failure;
  }
  throw new Error(
    `${wordsOf(failure)}; and the branch ${WORKFLOW_PR_BRANCH}, which this run created, could not be deleted (${kept}), so the next pass finds it and leaves it alone: delete it by hand`,
  );
}

/** A create that failed may still have reached GitHub: the answer to one that was carried out can be lost to a timeout or a reset connection, and the branch then exists with no pull request, which the next pass would leave alone for good. So after a failed create that is not a confirmed refusal (the branch exists, or its head moved: somebody else's, untouched) the branch's head is read once, and a branch that ends exactly at the commit this run cut from is deleted like any other branch the run gives up. The commit is proof enough here, whoever made the ref: a branch that ends at the default branch's own commit holds no commit of its own, so deleting it loses none. A branch that is not there, cannot be read, or ends at any other commit is left untouched. The create's failure is thrown either way. */
export async function unsureCut(
  repo: BranchHeads & { deleteBranch(branch: string): Promise<void> },
  failure: unknown,
  cutFrom: string,
): Promise<never> {
  if (isConfirmedRefusal(failure)) {
    throw failure;
  }
  const head = await repo.headSha(WORKFLOW_PR_BRANCH).catch(() => undefined);

  if (head !== cutFrom) {
    throw failure;
  }

  return abandoned(repo, failure);
}

interface BranchHeads {
  headSha(branch: string): Promise<string>;
}

function isConfirmedRefusal(failure: unknown): boolean {
  return (
    failure instanceof BranchExistsError || failure instanceof BranchMovedError
  );
}

function wordsOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}
