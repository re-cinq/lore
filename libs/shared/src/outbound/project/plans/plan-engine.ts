import type { RefineRequest } from "./plan-briefs.js";
import type { RefineSection } from "./refine-asks.js";
import type { ApprovalDecision, PlanRef } from "./planning-line.js";

/** A plan as the routes hold it. */
export type PlanSubject = PlanRef & { status: string };

/** The drafting route's body. */
export interface DraftingRequest {
  known: string;
  createdBy: string;
}

/** Refine all's ask: the sections with settled input, and who pressed the button. */
export interface RefineAllRequest {
  actor: string;
  sections: RefineSection[];
}

/** What the plan routes ask of a plan's planning line, the same whichever engine holds it. Each verb answers what its route answers: a run or task id, or nothing. */
export interface PlanVerbs {
  draft(plan: PlanSubject, request: DraftingRequest): Promise<string>;
  refine(plan: PlanSubject, request: RefineRequest): Promise<void>;
  /** Refine all: every section of the request in one run, whose id it answers. */
  refineAll(plan: PlanSubject, request: RefineAllRequest): Promise<string>;
  approvalDecision(plan: PlanSubject): Promise<ApprovalDecision>;
  handOverApproved(plan: PlanSubject, approvedBy: string): Promise<void>;
  reopen(plan: PlanSubject, actor: string): Promise<void>;
  openForAuthor(
    plan: PlanSubject,
    reopen: (planId: string) => Promise<unknown>,
  ): Promise<boolean>;
  startSpecWork(plan: PlanSubject): Promise<string>;
  reworkSpec(plan: PlanSubject, actor: string): Promise<string>;
  validate(plan: PlanSubject, actor: string): Promise<string>;
  sketch(plan: PlanSubject, actor: string): Promise<string>;
}

/** The verbs that hand the plan's content to its line; the rest only read where the line is and report to it. */
export type PlanContentVerbs = Pick<
  PlanVerbs,
  | "draft"
  | "refine"
  | "refineAll"
  | "sketch"
  | "handOverApproved"
  | "startSpecWork"
>;
