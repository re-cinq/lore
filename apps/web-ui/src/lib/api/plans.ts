import "server-only";
import type {
  PlanDocument,
  PlanKind,
  PlanMeta,
} from "@re-cinq/planning-document";
import { apiFetch } from "./client";
import type { ApiResult } from "./result";
import type { components } from "./schema";

// Plans live in lore-api (ADR-047): the /api/plans routes are planning-sync's own, the repo-scoped ones are Lore's.
type PlanList = components["schemas"]["PlanList"];
type CollabToken = components["schemas"]["PlanCollabToken"];

export type PlanSummary = PlanList["plans"][number];

export interface NewPlan {
  repo: string;
  title: string;
  type: PlanKind;
  createdBy: string;
}

export interface StoredPlan {
  json: PlanDocument;
  contentHash: string;
  version: number;
}

export function listPlans(repo: string): Promise<ApiResult<PlanList>> {
  return apiFetch("lore-api", `/api/repos/${repo}/plans`);
}

export function createPlan(
  plan: NewPlan,
): Promise<ApiResult<{ meta: PlanMeta; documentName: string }>> {
  return apiFetch("lore-api", "/api/plans", { method: "POST", body: plan });
}

export function readPlan(planId: string): Promise<ApiResult<StoredPlan>> {
  return apiFetch("lore-api", `/api/plans/${planId}`);
}

/** The user story issue a plan has, and where it lives; both null when none is linked. */
export interface PlanStory {
  issueNumber: number | null;
  issueUrl: string | null;
}

export function readPlanStory(planId: string): Promise<ApiResult<PlanStory>> {
  return apiFetch("lore-api", `/api/plans/${planId}/story`);
}

/** Saves the plan's user story, or with a null issue number removes the link; every later planning run starts with what is saved here. */
export function savePlanStory(
  planId: string,
  issueNumber: number | null,
  setBy: string,
): Promise<ApiResult<PlanStory>> {
  return apiFetch("lore-api", `/api/plans/${planId}/story`, {
    method: "POST",
    body: { issueNumber, setBy },
  });
}

/** Lore's own approve: refused before the status flips while the planning agent is still writing. */
export function approvePlan(
  repo: string,
  planId: string,
  approvedBy: string,
): Promise<ApiResult<PlanMeta>> {
  return apiFetch("lore-api", `/api/repos/${repo}/plans/${planId}/approve`, {
    method: "POST",
    body: { approvedBy },
  });
}

/** Reopens an approved plan for writing; an open spec PR is sent back to the author. */
export function reopenPlan(
  repo: string,
  planId: string,
  reopenedBy: string,
): Promise<ApiResult<PlanMeta>> {
  return apiFetch("lore-api", `/api/repos/${repo}/plans/${planId}/reopen`, {
    method: "POST",
    body: { reopenedBy },
  });
}

/** Removes the plan for good, with its document and versions. */
export function deletePlan(
  repo: string,
  planId: string,
): Promise<ApiResult<{ id: string }>> {
  return apiFetch("lore-api", `/api/repos/${repo}/plans/${planId}`, {
    method: "DELETE",
  });
}

/** A fresh spec pass for an approved plan whose spec work failed, or whose specs merged and need revising. */
export function startSpecWork(
  repo: string,
  planId: string,
  createdBy: string,
): Promise<ApiResult<{ task_id: string }>> {
  return apiFetch("lore-api", `/api/repos/${repo}/plans/${planId}/spec-work`, {
    method: "POST",
    body: { createdBy },
  });
}

/** The spec writer runs again in the plan's line with the spec PR's unresolved review; lore-api refuses while nothing waits for review or nothing is open on the PR. */
export function reworkSpecs(
  repo: string,
  planId: string,
  actor: string,
): Promise<ApiResult<{ run_id: string }>> {
  return apiFetch(
    "lore-api",
    `/api/repos/${repo}/plans/${planId}/spec-rework`,
    { method: "POST", body: { actor } },
  );
}

/** Runs the outline's validation again ahead of approval. */
export function validatePlan(
  repo: string,
  planId: string,
  actor: string,
): Promise<ApiResult<{ run_id: string }>> {
  return apiFetch("lore-api", `/api/repos/${repo}/plans/${planId}/validate`, {
    method: "POST",
    body: { actor },
  });
}

/** Sends every section with settled input to the planning agent in one run; lore-api refuses when nothing waits or another run of the plan is open. */
export function refineAllSections(
  repo: string,
  planId: string,
  actor: string,
): Promise<ApiResult<{ run_id: string; sections: string[] }>> {
  return apiFetch("lore-api", `/api/repos/${repo}/plans/${planId}/refine-all`, {
    method: "POST",
    body: { actor },
  });
}

/** Asks the sketch agent to draw the plan's Prototype section; lore-api refuses an approved plan and one an agent is working on. */
export function askPrototype(
  repo: string,
  planId: string,
  actor: string,
): Promise<ApiResult<{ run_id: string }>> {
  return apiFetch("lore-api", `/api/repos/${repo}/plans/${planId}/prototype`, {
    method: "POST",
    body: { actor },
  });
}

/** A short-lived token that opens the plan's socket as this person; the caller has already checked their access to the repo. */
export function mintCollabToken(
  repo: string,
  planId: string,
  user: { id: string; name: string },
  role: "read" | "write",
): Promise<ApiResult<CollabToken>> {
  return apiFetch(
    "lore-api",
    `/api/repos/${repo}/plans/${planId}/collab-token`,
    {
      method: "POST",
      body: { user, role },
    },
  );
}

export type PlanRunStreamToken = components["schemas"]["PlanRunStreamToken"];

/** A short-lived token that opens this plan's `plan-run` channel of the live socket as this person; the caller has already checked their access to the repo. */
export function mintPlanRunToken(
  repo: string,
  planId: string,
  user: { id: string; name: string },
): Promise<ApiResult<PlanRunStreamToken>> {
  return apiFetch(
    "lore-api",
    `/api/repos/${repo}/plans/${planId}/run-stream-token`,
    { method: "POST", body: { user } },
  );
}

/** Writes what the author already knows into the new plan's intent, as an ordinary agent edit people then see in the document. */
export function seedPlan(
  planId: string,
  actor: string,
  paragraphs: string[],
): Promise<ApiResult<PlanDocument>> {
  return apiFetch("lore-api", `/api/plans/${planId}/agent-edits`, {
    method: "POST",
    body: {
      actor,
      ops: [{ op: "set-section-text", slot: "intent", paragraphs }],
    },
  });
}

/** What the planning agent's draft is asked with: what the author already knows, and who asks. */
export interface DraftingRequest {
  known: string;
  createdBy: string;
}

/** Starts the planning agent's first draft of the plan. */
export function startDrafting(
  repo: string,
  planId: string,
  request: DraftingRequest,
): Promise<ApiResult<{ task_id: string }>> {
  return apiFetch("lore-api", `/api/repos/${repo}/plans/${planId}/drafting`, {
    method: "POST",
    body: request,
  });
}

/** The editor's Refine ask for one section; lore-api answers 409 while the agent is still at work. */
export interface RefineAsk {
  slot: string;
  title: string;
  baseHash: string;
  inputs: unknown;
  uses: unknown;
}

export function askRefine(
  repo: string,
  planId: string,
  refine: RefineAsk & { actor: string },
): Promise<ApiResult<{ ok: true }>> {
  return apiFetch("lore-api", `/api/repos/${repo}/plans/${planId}/refine`, {
    method: "POST",
    body: refine,
  });
}
