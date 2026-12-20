import { ANSWERED_STATIONS } from "../../../domain/loops/answered-stations.js";
import {
  PLAN_CREATE,
  PLAN_PROTOTYPE,
  PLAN_REFINE,
  PLAN_VALIDATE,
  type PlanLine,
} from "./plan-run.js";

/** What a refusal reads of a line, whichever engine read it: the floor spells an open line `open` and a delivered one `success`, where Postgres says `running` and `completed`. */
export type RefinableLine = Pick<PlanLine, "status" | "outcome" | "open">;

const OPEN_STATUSES = new Set(["queued", "running", "open"]);
const SUCCESS_OUTCOMES = new Set(["completed", "success"]);
const DRAFTING_LINES = [
  PLAN_CREATE,
  PLAN_REFINE,
  PLAN_VALIDATE,
  PLAN_PROTOTYPE,
] as const;
// The nodes of a drafting pass: the agent writing, the pass settling, a validation someone asked for and the findings it delivers, and the sketch agent drawing with the pass that settles it. Each of them is editing the plan, so none of them may be joined.
const DRAFTING_NODES = new Set(
  DRAFTING_LINES.flatMap((line) => ANSWERED_STATIONS[line] ?? []),
);

/** Whether a drafting pass has the plan right now, which is the one thing that stops a Refine starting its own. */
export function agentHasThePlan(line: RefinableLine | null): boolean {
  return Boolean(line?.open && DRAFTING_NODES.has(line.open));
}

const APPROVED_RETRY =
  "the plan is approved and its spec work failed; retry the spec work, or reopen the plan to write again";
const APPROVED_REOPEN =
  "the plan is approved, so its sections are settled; reopen the plan to write again";

/** Why an approved plan's sections cannot be refined, worded for its page: it is read-only, so Reopen is offered in every state — a reopen mid spec work stops that work — and Retry once the spec work failed. A draft is never refused for where its line is, only for a pass already holding the plan, so this answers the approved half alone. */
export function approvedRefineRefusal(line: RefinableLine | null): string {
  if (line && OPEN_STATUSES.has(line.status)) {
    return APPROVED_REOPEN;
  }

  return !line || endedInFailure(line) ? APPROVED_RETRY : APPROVED_REOPEN;
}

// As the plan page reads a closed line: it failed unless it finished with its spec-tasks filed. An approved plan whose line failed is offered Retry, where one that delivered is offered Reopen.
function endedInFailure(line: RefinableLine): boolean {
  return (
    line.status === "failed" ||
    !SUCCESS_OUTCOMES.has(line.outcome ?? "completed")
  );
}
