// The auto-merge loop's last step (specs/protected-branch-merge): a green, reviewed pull request old enough to merge is approved and handed to GitHub, or merged by Lore where no rule asks for an approval.
import {
  blockingDependencyPrOpt,
  type PullReader,
} from "../../outbound/task-ordering.js";
import type { OwnedPath, OwnerAsk } from "./code-owner-ping.js";
import {
  LOOP_OFF,
  NEEDS_ADMINISTRATION_READ,
} from "@re-cinq/lore-shared/loops/merge-outside-failure.js";
import type { AuditLogEntry } from "@re-cinq/lore-shared/project/audit/audit-port.js";
import type {
  BranchRule,
  MergeMethod,
  PullRef,
} from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";

/** What approves: lore-reviewer when it is installed, otherwise Lore's own App. */
export interface Approver {
  /** Absent for lore-reviewer, which never opens a pull request. */
  login?: string;
  approve(prNumber: number, body: string): Promise<void>;
}

export interface MergeProject {
  pulls: {
    get(
      number: number,
    ): Promise<
      | (Pick<
          PullRef,
          "state" | "author" | "nodeId" | "baseBranch" | "autoMerge"
        > & { body?: string | null; branch?: string })
      | null
    >;
    getBranchRule(
      branch: string,
    ): Promise<
      Pick<
        BranchRule,
        | "requiredApprovals"
        | "codeOwnersReview"
        | "classicProtectionReadable"
        | "requiresUpToDate"
      >
    >;
    enableAutoMerge(nodeId: string, method: MergeMethod): Promise<void>;
    merge(number: number, method: MergeMethod): Promise<void>;
  };
  /** How many commits the default branch has that this branch lacks; undefined when GitHub cannot compare them. */
  branchBehindBy?(branch: string): Promise<number | undefined>;
  /** The changed files a CODEOWNERS row gives an owner, each with its owners. */
  codeOwners(prNumber: number): Promise<OwnedPath[]>;
  /** Tells the owners of those files, once per pull request, what only they can still do. */
  askCodeOwners(
    prNumber: number,
    owned: readonly OwnedPath[],
    ask: OwnerAsk,
  ): Promise<void>;
  /** The repository's auto-merge switch, read again at the last step: it may have been switched off while the run waited. */
  loopOn(): Promise<boolean>;
  audit: { write(entry: Omit<AuditLogEntry, "repo">): Promise<void> };
  /** Task IDs this task depends on (same task group); present when dependency ordering is configured. */
  getTaskDependsOn?(taskId: string): Promise<string[]>;
  /** The PR number for a given task ID, or null when the task has no PR. */
  getTaskPr?(taskId: string): Promise<number | null>;
}

export type MergeStep =
  | { outcome: "success"; state: "armed" | "merged" }
  | { outcome: "failed"; reason: string };

export const APPROVAL_BODY =
  "Approved by Lore's auto-merge loop: CI is green, Lore's review passed and every review thread is resolved.";

const SQUASH: MergeMethod = "squash";

/** Arms GitHub's auto-merge before approving where the base branch's rule asks for an approval (GitHub refuses to arm a pull request that can already merge), and merges directly where it asks for none, unless the pull request touches a path a code owner must approve. */
export async function approveAndMerge(
  project: MergeProject,
  approver: Approver | null,
  prNumber: number,
): Promise<MergeStep> {
  const pull = await project.pulls.get(prNumber);

  if (!pull || pull.state !== "open") {
    return settledStep(pull?.state);
  }

  const rule = await ruleOf(project, pull.baseBranch);
  const block = await armingBlock(project, prNumber, pull, rule);

  if (block) {
    return { outcome: "failed", reason: block };
  }

  const usable = approverFor(approver, pull.author);

  return rule.requiredApprovals > 0
    ? approveProtected(project, usable, { prNumber, pull, rule })
    : mergeUnprotected(project, usable, prNumber, rule);
}

type Rule = Pick<
  BranchRule,
  | "requiredApprovals"
  | "codeOwnersReview"
  | "classicProtectionReadable"
  | "requiresUpToDate"
>;

interface ProtectedTarget {
  prNumber: number;
  pull: Pick<PullRef, "nodeId" | "autoMerge">;
  rule: Rule;
}

export { LOOP_OFF, NEEDS_ADMINISTRATION_READ };

/** A branch rule that asks for an approval needs one GitHub counts; Lore's own App cannot give it on a pull request it opened. */
async function approveProtected(
  project: MergeProject,
  approver: Approver | null,
  target: ProtectedTarget,
): Promise<MergeStep> {
  return approver
    ? armAndApprove(project, approver, target)
    : { outcome: "failed", reason: NEEDS_REVIEWER };
}

function settledStep(state: string | undefined): MergeStep {
  return state === "merged"
    ? { outcome: "success", state: "merged" }
    : { outcome: "failed", reason: "the pull request is closed" };
}

export const NEEDS_REVIEWER =
  "needs the lore-reviewer App: GitHub refuses an approval from the App that opened this pull request";

export const NEEDS_CODE_OWNER =
  "needs a code owner: it changes a path CODEOWNERS assigns, and no rule on this branch asks for their approval before Lore merges";

export const BEHIND_MAIN =
  "behind main: its checks ran on an older base than the default branch's tip";

export const BLOCKED_BY_DEPENDENCY =
  "a dependency PR in the same task group has not merged yet; merge it first";

async function armingBlock(
  project: MergeProject,
  prNumber: number,
  pull: { body?: string | null; branch?: string },
  rule: Rule,
): Promise<string | null> {
  if (!(await project.loopOn())) {
    return LOOP_OFF;
  }

  if (await behindWithoutBranchRule(project, pull.branch, rule)) {
    return BEHIND_MAIN;
  }

  const dep = await depsBlocker(project, prNumber, pull.body);

  return dep != null ? BLOCKED_BY_DEPENDENCY : null;
}

async function behindWithoutBranchRule(
  project: MergeProject,
  branch: string | undefined,
  rule: Rule,
): Promise<boolean> {
  if (rule.requiresUpToDate || !branch || !project.branchBehindBy) {
    return false;
  }

  return ((await project.branchBehindBy(branch)) ?? 1) > 0;
}

function depsBlocker(
  project: MergeProject,
  prNumber: number,
  body: string | null | undefined,
): Promise<number | null> {
  return blockingDependencyPrOpt(
    project,
    project.pulls as PullReader,
    prNumber,
    body,
  );
}

/** lore-reviewer approves anything; Lore's own App cannot approve a pull request it opened. */
function approverFor(
  approver: Approver | null,
  author: string | undefined,
): Approver | null {
  if (!approver) {
    return null;
  }

  return approver.login !== undefined && approver.login === author
    ? null
    : approver;
}

const NO_RULE: Rule = { requiredApprovals: 0, codeOwnersReview: false };

async function ruleOf(
  project: MergeProject,
  baseBranch: string | undefined,
): Promise<Rule> {
  return baseBranch ? project.pulls.getBranchRule(baseBranch) : NO_RULE;
}

async function armAndApprove(
  project: MergeProject,
  approver: Approver,
  { prNumber, pull, rule }: ProtectedTarget,
): Promise<MergeStep> {
  if (!pull.autoMerge && pull.nodeId) {
    await project.pulls.enableAutoMerge(pull.nodeId, SQUASH);
    await project.audit.write(auditRow("auto_merge_armed", prNumber));
  }
  await approver.approve(prNumber, APPROVAL_BODY);
  await project.audit.write(auditRow(approvalEvent(approver), prNumber));

  if (rule.codeOwnersReview) {
    await askOwnersIfAny(project, prNumber, "approve");
  }

  return { outcome: "success", state: "armed" };
}

/** No rule asks for an approval, so none is needed to merge: Lore approves where it can, for the record, and merges. */
async function mergeUnprotected(
  project: MergeProject,
  approver: Approver | null,
  prNumber: number,
  rule: Rule,
): Promise<MergeStep> {
  if (rule.classicProtectionReadable === false) {
    return { outcome: "failed", reason: NEEDS_ADMINISTRATION_READ };
  }

  if (await askOwnersIfAny(project, prNumber, "approve and merge")) {
    return { outcome: "failed", reason: NEEDS_CODE_OWNER };
  }
  await approver?.approve(prNumber, APPROVAL_BODY);
  const refusal = await mergeRefusal(project, prNumber);

  if (refusal) {
    return { outcome: "failed", reason: refusal };
  }
  await project.audit.write(auditRow("auto_merge_merged", prNumber));

  return { outcome: "success", state: "merged" };
}

export const REFUSED_BY_GITHUB = "GitHub refused the merge";

/** GitHub answers 405 to a merge a rule of the branch forbids (a comment left open, a required check) and 409 to one the head no longer allows. Both are the pull request's own state, reported as a refusal so the loop waits for a push. Any other error is thrown: the step failed, the pull request did not. */
async function mergeRefusal(
  project: MergeProject,
  prNumber: number,
): Promise<string | null> {
  try {
    await project.pulls.merge(prNumber, SQUASH);

    return null;
  } catch (error) {
    const { status, message } = error as { status?: number; message?: string };

    if (status !== 405 && status !== 409) {
      throw error;
    }

    return `${REFUSED_BY_GITHUB}: ${message || status}`;
  }
}

/** Asks the owners of the changed paths CODEOWNERS assigns, read once; true when there were any. */
async function askOwnersIfAny(
  project: MergeProject,
  prNumber: number,
  ask: OwnerAsk,
): Promise<boolean> {
  const owned = await project.codeOwners(prNumber);

  if (owned.length > 0) {
    await project.askCodeOwners(prNumber, owned, ask);
  }

  return owned.length > 0;
}

/** lore-reviewer's approval is the row the merged-without-a-click KPI counts (`pipeline.v_auto_merge_kpis`); Lore's own App approves only a person's pull request. */
function approvalEvent(approver: Approver): AuditEvent {
  return approver.login === undefined
    ? "lore_reviewer_approved"
    : "auto_merge_approved";
}

type AuditEvent =
  | "auto_merge_armed"
  | "auto_merge_approved"
  | "lore_reviewer_approved"
  | "auto_merge_merged";

function auditRow(
  eventType: AuditEvent,
  prNumber: number,
): Omit<AuditLogEntry, "repo"> {
  return { event_type: eventType, payload: { prNumber } };
}
