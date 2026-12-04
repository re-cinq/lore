// The station the external floor dispatches for the auto-merge line (specs/protected-branch-merge): the approval and merge. The line fixes nothing; the loop that opened a pull request keeps it mergeable.
import { parsePullRequestUrl } from "@re-cinq/lore-sdk/station";
import { githubHost } from "@re-cinq/lore-shared/github-host.js";
import { defineStation } from "@re-cinq/floor-station";
import type { Handle, Report, RunningStation } from "@re-cinq/floor-station";
import { codeownersOf, ownersOfPath } from "@re-cinq/lore-shared/codeowners.js";
import { autoMergeEnabled } from "@re-cinq/lore-shared/loops/loop-enabled.js";
import { loreAppLogin } from "@re-cinq/lore-shared/project/github-installations/lore-app-login.js";
import { reviewerGitHubFor } from "@re-cinq/lore-shared/project/github-installations/lore-reviewer.js";
import { projectFor } from "../outbound/project-boot.js";
import { eventProxy, pipeline, taskStore } from "../outbound/queues.js";
import { createDependencyPort } from "../outbound/task-ordering.js";
import {
  approveAndMerge,
  REFUSED_BY_GITHUB,
  type Approver,
  type MergeProject,
  type MergeStep,
} from "./approve-merge/approve-merge.js";
import {
  askedAlready,
  codeOwnerPing,
  type OwnedPath,
} from "./approve-merge/code-owner-ping.js";

export interface ApproveMergeDeps {
  project(repo: string): Promise<MergeProject>;
  approver(repo: string): Promise<Approver | null>;
  /** Reports a GitHub refusal so blocked-reason can classify it. */
  emitRefusal?(repo: string, prNumber: number, message: string): Promise<void>;
}

export function approveMergeHandle(deps: ApproveMergeDeps): Handle {
  return async (brief): Promise<Report> => {
    const { repo, prNumber } = parsePullRequestUrl(
      brief.needs.pr_url,
      githubHost(),
    );
    const step = await runApproveAndMerge(deps, repo, prNumber);

    return reportForMergeStep(step);
  };
}

async function runApproveAndMerge(
  deps: ApproveMergeDeps,
  repo: string,
  prNumber: number,
): Promise<MergeStep> {
  const project = await deps.project(repo);
  const approver = await deps.approver(repo);

  try {
    const step = await approveAndMerge(project, approver, prNumber);

    await emitGitHubRefusal(deps, { repo, prNumber }, step);

    return step;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    await deps.emitRefusal?.(repo, prNumber, message).catch(() => undefined);
    throw error;
  }
}

/** A merge GitHub refused comes back as a named refusal, not a throw: it is announced like one that threw, so the blocked-reason station still hears of it. */
async function emitGitHubRefusal(
  deps: ApproveMergeDeps,
  { repo, prNumber }: { repo: string; prNumber: number },
  step: MergeStep,
): Promise<void> {
  if (step.outcome === "failed" && step.reason.startsWith(REFUSED_BY_GITHUB)) {
    await deps
      .emitRefusal?.(repo, prNumber, step.reason)
      .catch(() => undefined);
  }
}

function reportForMergeStep(step: MergeStep): Report {
  return step.outcome === "success"
    ? { outcome: "success", produced: { merge_state: step.state } }
    : {
        outcome: "failed",
        produced: { merge_blocked: step.reason },
        error: step.reason,
      };
}

const productionDeps: ApproveMergeDeps = {
  project: async (repo) => {
    const project = await projectFor(repo);
    const ordering = createDependencyPort(taskStore(), pipeline().taskQueue);

    return {
      pulls: project.pulls,
      audit: project.audit,
      branchBehindBy: (branch) => project.repo.branchBehindBy(branch),
      codeOwners: (prNumber) => ownedChanges(project, prNumber),
      askCodeOwners: async (prNumber, owned, ask) => {
        const comments = await project.pulls.listIssueComments(prNumber);

        if (!askedAlready(comments)) {
          await project.pulls.comment(prNumber, codeOwnerPing(owned, ask));
        }
      },
      loopOn: async () =>
        autoMergeEnabled(await project.settings.rawSettings()),
      ...ordering,
    };
  },
  approver: async (repo) => {
    const reviewer = await reviewerGitHubFor(repo);

    if (reviewer) {
      return {
        approve: (prNumber, body) =>
          reviewer.review(repo, prNumber, body, "APPROVE"),
      };
    }
    const { pulls } = await projectFor(repo);

    return {
      login: await loreAppLogin(),
      approve: (prNumber, body) => pulls.review(prNumber, body, "APPROVE"),
    };
  },
  emitRefusal: (repo, prNumber, message) =>
    eventProxy().emit({
      kind: "event",
      event: {
        eventName: "lore.pull_request.merge_refused",
        source: "internal",
        params: { repo, pr_number: prNumber, message },
      },
    }),
};

type Project = Awaited<ReturnType<typeof projectFor>>;

/** The pull request's changed files a CODEOWNERS row assigns, each with its owners. */
async function ownedChanges(
  project: Project,
  prNumber: number,
): Promise<OwnedPath[]> {
  const [files, codeowners] = await Promise.all([
    project.pulls.listFiles(prNumber),
    codeownersOf(project.repo),
  ]);

  return files
    .map((path) => ({ path, owners: ownersOfPath(path, codeowners) }))
    .filter((row) => row.owners.length > 0);
}

/** Runs the approve-and-merge step for one PR outside a floor dispatch. */
export async function armAutoMergeFor(
  repo: string,
  prNumber: number,
): Promise<MergeStep> {
  return approveAndMerge(
    await productionDeps.project(repo),
    await productionDeps.approver(repo),
    prNumber,
  );
}

export function startAutoMergeStations(): RunningStation[] {
  return [
    defineStation("auto-merge-approve", approveMergeHandle(productionDeps)),
  ];
}
