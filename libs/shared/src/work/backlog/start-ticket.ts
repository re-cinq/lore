import { implementationLoopBranch } from "../../domain/subject-keys.js";
import type { IssueRef } from "../../outbound/project/lib/github-port.js";
import type { LoopTickDeps } from "./implementation-loop-tick.js";
import { UPKEEP_ENTRY } from "./loop-pr-upkeep.js";
import { decideBranchResume } from "./resume-branch.js";
import { implementationTicketDescription } from "../../domain/backlog/ticket-description.js";
import { readTicketOwner } from "./ticket-owner.js";

/** Mints the ticket's task and hands it to whoever starts it, on its own branch and continuing the work the branch already has. */
export async function startTicket(
  repo: string,
  picked: IssueRef,
  deps: LoopTickDeps,
): Promise<void> {
  const branch = implementationLoopBranch(picked.number);
  const [resume, ownerId] = await Promise.all([
    resolveResume(repo, picked, branch, deps),
    readTicketOwner(
      {
        events: () => deps.issueEvents(repo, picked.number),
        rawSettings: () => deps.rawSettings(repo),
      },
      picked.authorId,
    ),
  ]);

  await dispatchLoopTask({ repo, picked, branch, resume, ownerId }, deps);
}

interface LoopDispatchInput {
  repo: string;
  picked: IssueRef;
  branch: string;
  resume: ReturnType<typeof decideBranchResume>;
  ownerId: number | null;
}

/** Creates the backlog task, stamps the issue link onto it, and hands it to whoever starts it. A ticket whose pull request is open and ready for review continues at `sync-pr`, where its pull request is: starting it at the line's entry made `dod` judge the finished branch and close re-cinq/Otto #326 as "already resolved" while its pull request still had review findings to address (2026-10-25). */
async function dispatchLoopTask(
  input: LoopDispatchInput,
  deps: LoopTickDeps,
): Promise<void> {
  const { repo, picked, branch, resume, ownerId } = input;
  const description = implementationTicketDescription(picked);
  const taskId = await mintTask(input, description, deps);
  const openPr = resume.resume ? resume.openPr : null;

  logDispatch(input, taskId);
  await deps.started({
    repo,
    taskId,
    branch,
    issue: picked,
    description,
    openPr,
    ownerId,
    ...(openPr?.draft === false ? { entry: UPKEEP_ENTRY } : {}),
  });
}

async function mintTask(
  input: LoopDispatchInput,
  description: string,
  deps: LoopTickDeps,
): Promise<string> {
  const { repo, picked } = input;
  const task = await deps.createTask({
    description,
    taskType: "implementation-loop",
    targetRepo: repo,
    createdBy: "implementation-loop",
    contextBundle: loopContextBundle(picked, input.branch),
  });

  await deps.setTaskColumns(task.task_id, {
    issue_number: picked.number,
    ...(picked.url ? { issue_url: picked.url } : {}),
  });

  return task.task_id;
}

function logDispatch(input: LoopDispatchInput, taskId: string): void {
  const { repo, picked, branch, resume } = input;

  console.log(
    `[implementation-loop] ${repo}: picked #${picked.number} as task ${taskId}` +
      (resume.resume ? ` (continuing ${branch})` : ""),
  );
}

function loopContextBundle(
  picked: IssueRef,
  branch: string,
): Record<string, unknown> {
  return {
    github_issue_number: picked.number,
    ...(picked.url ? { github_issue_url: picked.url } : {}),
    branch,
  };
}

/** Continuing a branch is silent by design: the run is started with the branch's pull request, and GitHub is told nothing. Deleting the branch is the owner's restart lever. */
async function resolveResume(
  repo: string,
  picked: IssueRef,
  branch: string,
  deps: LoopTickDeps,
): Promise<ReturnType<typeof decideBranchResume>> {
  const [branchExists, openPr, branchMerged] = await Promise.all([
    deps.branchExists(repo, branch),
    deps.openPrForBranch(repo, branch),
    deps.branchMerged(repo, branch),
  ]);

  return decideBranchResume({
    branchExists,
    branchMerged,
    issueLabels: picked.labels,
    openPr,
  });
}
