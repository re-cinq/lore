"use server";

import { githubHost } from "@/lib/github-host";
import { redirect } from "next/navigation";
import {
  approvePlan,
  askPrototype,
  askRefine,
  deletePlan,
  mintCollabToken,
  mintPlanRunToken,
  reopenPlan,
  savePlanStory,
  startDrafting,
  startSpecWork,
  type RefineAsk,
  reworkSpecs,
  refineAllSections,
  validatePlan,
} from "@/lib/api/plans";
import type { ApiResult } from "@/lib/api/result";
import { storyIssueOf } from "@/lib/plan-input";
import { planUserOf, type PlanSession, type PlanUser } from "@/lib/plan-user";
import { getSession } from "@/lib/session";
import { userCanAccessRepo } from "@/lib/user-repo-access";
import type { PlanSocket } from "./plan-actions";

type Allowed = { user: PlanUser } | { error: string };

/** A fresh token for this plan's `plan-run` channel, for every reopen after the one the page rendered with. */
export async function mintPlanRunTokenAction(
  fullName: string,
  planId: string,
): Promise<{ token: string } | { error: string }> {
  const allowed = await allowedUser(fullName);

  if ("error" in allowed) {
    return allowed;
  }
  const minted = await mintPlanRunToken(fullName, planId, allowed.user);

  return minted.status === "ok"
    ? { token: minted.data.token }
    : { error: "Could not load the planning run." };
}

export async function openPlanSocketAction(
  fullName: string,
  planId: string,
): Promise<PlanSocket | { error: string }> {
  const allowed = await allowedUser(fullName);

  if ("error" in allowed) {
    return allowed;
  }
  const minted = await mintCollabToken(fullName, planId, allowed.user, "write");

  return minted.status === "ok"
    ? minted.data
    : { error: "Could not open the plan." };
}

export async function approvePlanAction(
  fullName: string,
  planId: string,
): Promise<{ error?: string }> {
  const allowed = await allowedUser(fullName);

  if ("error" in allowed) {
    return allowed;
  }
  const approved = await approvePlan(fullName, planId, allowed.user.id);

  return approved.status === "ok" ? {} : { error: approvalRefusal(approved) };
}

type ApprovalProblem = { code: string };

// A refusal carrying the validation report is the outline's job to explain; any other reason is lore-api's own sentence.
function approvalRefusal(result: ApiResult<unknown>): string {
  const problems =
    result.status === "error" &&
    (result.body as { problems?: unknown }).problems;

  if (!problems) {
    return refusalOf(result);
  }

  const unresolvedCount = isApprovalProblems(problems)
    ? problems.filter((problem) => problem.code === "unresolved-finding").length
    : 0;

  return unresolvedCount > 0
    ? unresolvedFindingsRefusal(unresolvedCount)
    : "The plan is not ready to approve yet.";
}

function isApprovalProblems(value: unknown): value is ApprovalProblem[] {
  return Array.isArray(value);
}

function unresolvedFindingsRefusal(count: number): string {
  const noun = count === 1 ? "finding" : "findings";
  const pronoun = count === 1 ? "it" : "them";

  return `The plan has ${count} unresolved ${noun}; resolve ${pronoun} before approving.`;
}

// lore-api's reasons are lower-case clauses; the page shows them as sentences.
function refusalOf(result: ApiResult<unknown>): string {
  const reason = result.status === "error" ? result.message : "";

  return reason
    ? `${reason[0].toUpperCase()}${reason.slice(1)}.`
    : "Something went wrong.";
}

/** An approved plan back to writing; an open spec PR is sent back to the author, and approving again updates it. */
export async function reopenPlanAction(
  fullName: string,
  planId: string,
): Promise<{ error?: string }> {
  return inUsersName(fullName, planId, reopenPlan);
}

/** Deletes the plan for good and goes back to the repo's plans. */
export async function deletePlanAction(
  fullName: string,
  planId: string,
): Promise<{ error?: string }> {
  const allowed = await allowedUser(fullName);

  if ("error" in allowed) {
    return allowed;
  }
  const deleted = await deletePlan(fullName, planId);

  if (deleted.status !== "ok") {
    return { error: refusalOf(deleted) };
  }
  redirect(`/repos/${fullName}/plans`);
}

/** A fresh spec pass for an approved plan whose spec work failed, or whose merged specs it revises. */
export async function retrySpecWorkAction(
  fullName: string,
  planId: string,
): Promise<{ error?: string }> {
  return inUsersName(fullName, planId, startSpecWork);
}

/** The spec writer again on the same PR, reading its review; anything against the plan comes back to the plan. */
export async function reworkSpecsAction(
  fullName: string,
  planId: string,
): Promise<{ error?: string }> {
  return inUsersName(fullName, planId, reworkSpecs);
}

/** Runs the outline's validation again ahead of approval. */
export async function validatePlanAction(
  fullName: string,
  planId: string,
): Promise<{ error?: string }> {
  return inUsersName(fullName, planId, validatePlan);
}

/** Sends every section with settled input to the planning agent in one run. */
export async function refineAllAction(
  fullName: string,
  planId: string,
): Promise<{ error?: string }> {
  return inUsersName(fullName, planId, refineAllSections);
}

/** The sketch agent draws the plan's Prototype section. */
export async function generatePrototypeAction(
  fullName: string,
  planId: string,
): Promise<{ error?: string }> {
  return inUsersName(fullName, planId, askPrototype);
}

export async function refinePlanAction(
  fullName: string,
  planId: string,
  refine: RefineAsk,
): Promise<{ error?: string }> {
  return inUsersName(fullName, planId, (repo, id, userId) =>
    askRefine(repo, id, { ...refine, actor: userId }),
  );
}

/** A fresh draft for a plan whose planning run failed or never started — the run page cannot retry a run that failed on its first node. */
export async function draftAgainAction(
  fullName: string,
  planId: string,
): Promise<{ error?: string }> {
  const allowed = await allowedUser(fullName);

  if ("error" in allowed) {
    return allowed;
  }
  const started = await startDrafting(fullName, planId, {
    known: "",
    createdBy: allowed.user.id,
  });

  return started.status === "ok"
    ? {}
    : { error: "Could not start a new draft." };
}

/** Links the plan to the issue the text names, an issue URL of this repo or its number; every planning run from now on starts with it. */
export async function savePlanStoryAction(
  fullName: string,
  planId: string,
  text: string,
): Promise<{ error?: string }> {
  const named = storyIssueOf(text, fullName, githubHost());

  if ("error" in named) {
    return named;
  }

  return inUsersName(fullName, planId, (_repo, id, userId) =>
    savePlanStory(id, named.issue, userId),
  );
}

/** Removes the plan's user story link; it stays removed even where an earlier run named one. */
export async function removePlanStoryAction(
  fullName: string,
  planId: string,
): Promise<{ error?: string }> {
  return inUsersName(fullName, planId, (_repo, id, userId) =>
    savePlanStory(id, null, userId),
  );
}

type PlanRoute = (
  repo: string,
  planId: string,
  userId: string,
) => Promise<ApiResult<unknown>>;

// A lore-api plan route called in the signed-in person's name; a refusal comes back worded for the page.
async function inUsersName(
  fullName: string,
  planId: string,
  route: PlanRoute,
): Promise<{ error?: string }> {
  const allowed = await allowedUser(fullName);

  if ("error" in allowed) {
    return allowed;
  }
  const answer = await route(fullName, planId, allowed.user.id);

  return answer.status === "ok" ? {} : { error: refusalOf(answer) };
}

// Every action is bound to one plan of one repo on the server; the person must be signed in and able to see the repo on GitHub.
async function allowedUser(fullName: string): Promise<Allowed> {
  const user = planUserOf((await getSession()) as PlanSession | null);

  if (!user) {
    return { error: "Sign in to open this plan." };
  }

  return (await userCanAccessRepo(fullName))
    ? { user }
    : { error: "You do not have access to this repo." };
}
