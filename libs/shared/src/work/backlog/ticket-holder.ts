// Whether earlier work still holds a backlog ticket. A parked run settles its task as `completed` with no pull request or with its draft, and counting every completed task as "its pull request awaits review" kept re-cinq/Otto's re-queued tickets out of the loop for weeks.
import {
  implementationLoopBranch,
  issueOfImplementationLoopBranch,
} from "../../domain/subject-keys.js";
import type { Project } from "../../outbound/project/index.js";
import { isSettledTask } from "../../domain/task-states.js";

export interface TicketHolderDeps {
  activeTaskByIssue(
    repo: string,
    issueNumber: number,
  ): Promise<{ id: string; status: string } | null>;
  openPrForBranch(
    repo: string,
    branch: string,
  ): Promise<{ number: number; draft?: boolean } | null>;
}

/** The task still holding the ticket: one in flight, or a settled one whose pull request is open and ready for review. A draft holds nothing: the run that opened it had not finished the ticket, and the next one continues its branch. */
export async function taskHoldingTicket(
  deps: TicketHolderDeps,
  repo: string,
  issueNumber: number,
): Promise<{ id: string } | null> {
  const task = await deps.activeTaskByIssue(repo, issueNumber);

  if (!task || !isSettledTask(task.status)) {
    return task;
  }
  const openPr = await deps.openPrForBranch(
    repo,
    implementationLoopBranch(issueNumber),
  );

  return openPr && openPr.draft !== true ? task : null;
}

/** The open pull request whose head is the branch, or null. */
export async function openPrOnBranch(
  project: Pick<Project, "pulls">,
  branch: string,
): Promise<{ number: number; url: string; draft: boolean } | null> {
  const open = await project.pulls.list();
  const forBranch = open.find((pr) => pr.branch === branch);

  return forBranch
    ? {
        number: forBranch.number,
        url: forBranch.url,
        draft: forBranch.draft === true,
      }
    : null;
}

/** The issues whose ticket branch has an open pull request, draft or ready, read with one list of the repository's open pull requests; a failed read throws. A pull request counts only when its head branch lives in the repository itself: a fork's branch of the same name is no ticket of this loop's. */
export async function openTicketPrIssues(
  project: Pick<Project, "pulls">,
  repo: string,
): Promise<number[]> {
  const open = await project.pulls.list();

  return open
    .filter((pr) => pr.headRepo?.toLowerCase() === repo.toLowerCase())
    .map((pr) => issueOfImplementationLoopBranch(pr.branch))
    .filter((issue): issue is number => issue !== null);
}
