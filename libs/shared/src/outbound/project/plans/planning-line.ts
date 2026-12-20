import { type PlanLine } from "./plan-run.js";
import { type ParkedTarget } from "../assembly-runs/parked-node.js";
import { PLAN_ANALYSE_SPECS } from "../../../domain/loops/answered-stations.js";

/* A plan's planning line (ADR-047): the agent drafts, people refine and approve, and approval moves the plan on to its spec PR and spec-tasks. */

/** What GitHub says of a spec PR now; null when it is gone. */
export type SpecPrState = "open" | "closed" | "merged" | null;

export interface PlanRef {
  id: string;
  repo: string;
  title: string;
}

/** The node the spec work enters when a plan is approved with no line waiting on its author: the draft is settled, so the line skips it. */
export const SPEC_WORK_ENTRY = PLAN_ANALYSE_SPECS;

export const NOT_APPROVED = "the plan is not approved";

/** Why any button is refused while one of the plan's planning runs is open: two agents would edit the same plan. */
export const PLANNING_RUN_OPEN = "another planning run of this plan is open";

/** What approving the plan does to its line. */
export type ApprovalDecision =
  | { kind: "hand-over" }
  | { kind: "start-spec-work" }
  | { kind: "refused"; reason: string };

/** The decision for a line already read, whichever engine read it. */
export function approvalDecisionOf(line: PlanLine | null): ApprovalDecision {
  if (line?.parkedAuthor) {
    return { kind: "hand-over" };
  }

  if (!line || line.open === null) {
    return { kind: "start-spec-work" };
  }

  return { kind: "refused", reason: PLANNING_RUN_OPEN };
}

/** A line for `reopenActionOf`, whichever engine read it: the park it may report to is typed by that engine. */
export interface ReopenableLine<Parked extends ParkedTarget> extends Pick<
  PlanLine,
  "lineId" | "open" | "parkedAuthor"
> {
  parkedMerged: Parked | null;
}

/** What reopening the plan does to its line. */
export type ReopenAction<Parked extends ParkedTarget> =
  | { kind: "report"; parked: Parked }
  | { kind: "cancel"; runId: string }
  | { kind: "nothing" };

/** A line waiting on the spec PR is reported to; one the spec work is on is cancelled, since the plan its people are about to rewrite is no longer the plan that work is writing specs from. A line already at the author, ended or never started needs neither. */
export function reopenActionOf<Parked extends ParkedTarget>(
  line: ReopenableLine<Parked> | null,
): ReopenAction<Parked> {
  if (!line || line.open === null || line.parkedAuthor) {
    return { kind: "nothing" };
  }

  return line.parkedMerged
    ? { kind: "report", parked: line.parkedMerged }
    : { kind: "cancel", runId: line.lineId };
}

/** `openForAuthor` for a line already read, whichever engine read it; an approved plan is reopened while the author waits or the approval is handing it back. */
export async function reopenWhenAuthorWaits(
  line: Pick<PlanLine, "parkedAuthor" | "handingBack"> | null,
  plan: { id: string; status: string },
  reopen: (planId: string) => Promise<unknown>,
): Promise<boolean> {
  const locked =
    plan.status === "approved" &&
    Boolean(line?.parkedAuthor || line?.handingBack);

  if (locked) {
    await reopen(plan.id);
  }

  return locked;
}
