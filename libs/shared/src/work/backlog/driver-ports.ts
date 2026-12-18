// The ports of the loop's driver that are the same whichever process runs it: Lore's own Floor and the stations service bind these once, and add only what differs between them (how a run is found open, and how a ticket is started).
import type { Project } from "../../outbound/project/index.js";
import type { LoopTickDeps } from "./implementation-loop-tick.js";
import type { LoopRunClosedDeps } from "./loop-run-closed.js";
import type { TicketGuardDeps } from "./ticket-guards.js";
import { openPrOnBranch, openTicketPrIssues } from "./ticket-holder.js";

type ProjectOf = (
  repo: string,
) => Promise<Pick<Project, "issues" | "repo" | "pulls">>;

export interface TickSources {
  settings: {
    allRepos: LoopTickDeps["listRepos"];
    rawSettings: LoopTickDeps["rawSettings"];
    isOnboarded: LoopTickDeps["isOnboarded"];
  };
  taskQueue: {
    activeTaskByIssue: LoopTickDeps["activeTaskByIssue"];
    setColumns: LoopTickDeps["setTaskColumns"];
  };
  tasks: { create: LoopTickDeps["createTask"] };
  projectOf: ProjectOf;
}

export function tickPortsOf({
  settings,
  taskQueue,
  tasks,
  projectOf,
}: TickSources): Omit<LoopTickDeps, "openTicketRunIssues" | "started"> {
  return {
    ...ticketGuardPortsOf({ settings, taskQueue, projectOf }),
    listRepos: () => settings.allRepos(),
    createTask: (input) => tasks.create(input),
    setTaskColumns: (taskId, columns) => taskQueue.setColumns(taskId, columns),
    ...repoPortsOf(projectOf),
  };
}

/** What asking whether one ticket may start reads, for a process that starts nothing itself. */
export function ticketGuardPortsOf({
  settings,
  taskQueue,
  projectOf,
}: Pick<TickSources, "settings" | "projectOf"> & {
  taskQueue: Pick<TickSources["taskQueue"], "activeTaskByIssue">;
}): TicketGuardDeps {
  return {
    rawSettings: (repo) => settings.rawSettings(repo),
    isOnboarded: (repo) => settings.isOnboarded(repo),
    activeTaskByIssue: (repo, issueNumber) =>
      taskQueue.activeTaskByIssue(repo, issueNumber),
    ...repoPortsOf(projectOf),
  };
}

type RepoPorts = Pick<
  LoopTickDeps,
  | "listIssues"
  | "branchExists"
  | "branchMerged"
  | "openBlockers"
  | "getIssue"
  | "issueEvents"
  | "openPrForBranch"
  | "openTicketPrIssues"
>;

/** What the tick reads from GitHub. `branchExists` is passed straight through: `decideBranchResume` reads an undefined answer as "unknown" and starts fresh, which is the safe direction — resuming a branch that is not there produces an empty PR. */
function repoPortsOf(projectOf: ProjectOf): RepoPorts {
  return {
    listIssues: async (repo) =>
      (await projectOf(repo)).issues.list({ state: "open" }),
    branchExists: async (repo, branch) =>
      (await projectOf(repo)).repo.branchExists(branch),
    branchMerged: async (repo, branch) =>
      (await projectOf(repo)).repo.branchMerged(branch),
    openBlockers: async (repo, issueNumber) =>
      (await projectOf(repo)).issues.openBlockers(issueNumber),
    getIssue: async (repo, issueNumber) =>
      (await projectOf(repo)).issues.get(issueNumber),
    issueEvents: async (repo, issueNumber) =>
      (await projectOf(repo)).issues.listEvents(issueNumber),
    openPrForBranch: async (repo, branch) =>
      openPrOnBranch(await projectOf(repo), branch),
    openTicketPrIssues: async (repo) =>
      openTicketPrIssues(await projectOf(repo), repo),
  };
}

/** What settling a ticket writes to GitHub. */
export function ticketPortsOf(
  projectOf: ProjectOf,
): Pick<LoopRunClosedDeps, "addLabel" | "comment" | "closeIssue" | "closePr"> {
  return {
    addLabel: async (repo, issueNumber, label) =>
      (await projectOf(repo)).issues.addLabel(issueNumber, label),
    comment: async (repo, issueNumber, body) => {
      await (await projectOf(repo)).issues.comment(issueNumber, body);
    },
    closeIssue: async (repo, issueNumber) =>
      (await projectOf(repo)).issues.close(issueNumber, "completed"),
    closePr: async (repo, prNumber) =>
      (await projectOf(repo)).pulls.close(prNumber),
  };
}
