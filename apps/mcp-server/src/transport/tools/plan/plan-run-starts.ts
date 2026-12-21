import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  proxyGetApi,
  proxyToApi,
  textResult,
  type ProxyResult,
} from "../shared/deps.js";
import { apiSegment } from "../shared/api-segment.js";
import { proxyRefusal } from "../shared/render-proxied.js";
import { repoParam, withRepo, type ServerMode } from "../shared/repo-scope.js";
import { planIdParam, planPath } from "./plan-id.js";
import { withOnboardedRepo } from "./onboarded-repo.js";

// lore-api writes the signed-in person's GitHub login where a plan route names who acts (specs/mcp-gateway-sign-in FR-061).
const SIGNED_IN_PERSON = "@me";

// One attempt: each of these starts a run or changes the plan's state, so a retry after an answer that got lost would start it twice.
const ONCE = { timeoutMs: 15_000, maxAttempts: 1 };

const COSTS =
  "Starts a planning run: an AI agent works on the plan for minutes and uses paid model calls. Tell the person so and have their yes before calling.";

interface Step {
  tool: string;
  /** The last segment of lore's own plan route. */
  verb: string;
  describes: string;
  /** The payload field that names who acts. */
  actor: "createdBy" | "actor" | "approvedBy" | "reopenedBy";
  done: string;
  /** How to follow what the step set going, where lore-api's answer names no run. */
  follow?: string;
}

/** The steps of the planning flow the web UI offers as buttons, one tool each (specs/mcp-gateway-sign-in FR-067). */
const STEPS: Step[] = [
  {
    tool: "lore_plan_draft",
    verb: "drafting",
    describes: `The first draft of a plan: the planning agent writes the plan from what its author knows and asks what only a person can decide. ${COSTS}`,
    actor: "createdBy",
    done: "The first draft is being written",
  },
  {
    tool: "lore_plan_refine",
    verb: "refine-all",
    describes: `Refines, in one run, every section of the plan that has an answered question or a resolved comment no refine has taken up yet; refused when nothing waits. ${COSTS}`,
    actor: "actor",
    done: "The plan is being refined",
  },
  {
    tool: "lore_plan_prototype",
    verb: "prototype",
    describes: `Draws the plan's Prototype section: diagrams of its architecture, flows and data, and sketches of the screens it changes. ${COSTS}`,
    actor: "actor",
    done: "The prototype is being drawn",
  },
  {
    tool: "lore_plan_validate",
    verb: "validate",
    describes: `Checks the plan against the repository and writes contradictions and gaps into the plan as findings, fixing none. ${COSTS}`,
    actor: "actor",
    done: "The plan is being checked",
  },
  {
    tool: "lore_plan_approve",
    verb: "approve",
    describes:
      "Approves the plan as the signed-in person. This is the costliest step: it starts at once a run that writes the spec and opens its pull request, with paid model calls. What follows costs more and is not started here: once a person merges the spec pull request Lore files its tickets, and where the repository's implementation loop is on it builds them to pull requests. Call only on the person's explicit word to approve this plan; refused while the planning agent is still writing, or with what the plan still lacks.",
    actor: "approvedBy",
    done: "The plan is approved and its spec is being written",
    follow:
      "lore_list_runs with line plan-approve shows the run; lore_plan_list shows the plan as approved.",
  },
  {
    tool: "lore_plan_reopen",
    verb: "reopen",
    describes:
      "Reopens an approved plan for writing, as the signed-in person; an open spec pull request goes back to its author. Starts no run.",
    actor: "reopenedBy",
    done: "The plan is open for writing again",
    follow: "Read it with lore_plan_read.",
  },
];

interface Asked {
  repo: string;
  plan_id: string;
  known?: string;
}

export function registerPlanRunStartTools(server: McpServer, mode: ServerMode) {
  for (const step of STEPS) {
    server.tool(
      step.tool,
      step.describes,
      inputOf(step, mode),
      (args: { repo?: string; plan_id: string; known?: string }) =>
        withRepo(args, mode, (asked) =>
          withOnboardedRepo(asked.repo, (repo) =>
            take(step, { ...asked, repo }),
          ),
        ),
    );
  }
}

function inputOf(step: Step, mode: ServerMode) {
  const common = { plan_id: planIdParam, repo: repoParam(mode) };

  return step.verb === "drafting"
    ? {
        ...common,
        known: z
          .string()
          .optional()
          .describe(
            "What the author already knows, for the agent to draft from. Left out, the plan's intent is used.",
          ),
      }
    : common;
}

async function take(step: Step, asked: Asked) {
  const payload = await payloadOf(step, asked);

  if (payload === null) {
    return textResult(
      `Could not read the intent of plan ${asked.plan_id}, which the first draft starts from. Nothing was started. Try again, or pass what the author knows as known.`,
    );
  }
  const answer = await proxyToApi(
    `/api/repos/${asked.repo}/plans/${apiSegment(asked.plan_id)}/${step.verb}`,
    payload,
    ONCE,
  );

  return answer.ok
    ? textResult(taken(step, asked, answer.body))
    : untaken(step, asked, answer);
}

/** What the step is asked with; null when the first draft's brief could not be read, so no paid run starts on an empty one. */
async function payloadOf(step: Step, asked: Asked) {
  const who: Record<string, string> = { [step.actor]: SIGNED_IN_PERSON };

  if (step.verb !== "drafting") {
    return who;
  }
  const known = asked.known ?? (await intentOf(asked.plan_id));

  return known === null ? null : { ...who, known };
}

/** The text of the plan's intent, which the first draft starts from when the caller says nothing more: empty for a plan that has none, null when it could not be read. */
async function intentOf(planId: string): Promise<string | null> {
  const view = await proxyGetApi(planPath(planId, "agent-view"));

  if (!view.ok) {
    return null;
  }
  const { sections = [] } = JSON.parse(view.body) as {
    sections?: Array<{ slot: string; blocks: Array<{ text?: string }> }>;
  };
  const intent = sections.find((section) => section.slot === "intent");

  return (intent?.blocks ?? []).map((block) => block.text ?? "").join("\n\n");
}

function taken(step: Step, { plan_id, repo }: Asked, body: string): string {
  const run = runOf(body);
  const follow = run
    ? ` (run ${run}). lore_get_run shows how far it is; read the plan with lore_plan_read when it has finished.`
    : `. ${step.follow ?? "lore_list_runs shows the run."}`;

  return `${step.done} for plan ${plan_id} in ${repo}${follow}`;
}

function runOf(body: string): string | undefined {
  const answer = JSON.parse(body) as { run_id?: string; task_id?: string };

  return answer.run_id ?? answer.task_id;
}

/** lore-api's refusal says why nothing started; an answer that never came may have started it, so the person is sent to look before trying again. */
function untaken(
  step: Step,
  { plan_id, repo }: Asked,
  refused: Extract<ProxyResult, { ok: false }>,
) {
  if (refused.reason !== "unreachable") {
    return proxyRefusal(refused, {
      op: step.tool,
      subject: `plan ${plan_id}`,
      toolName: step.tool,
    });
  }

  return textResult(
    "status" in refused
      ? `Lore did not do it for plan ${plan_id}: ${whyOf(refused)}. Nothing was started.`
      : `Lore did not answer whether it was done for plan ${plan_id} in ${repo} (${refused.detail}). Check lore_plan_list and lore_list_runs before trying again.`,
  );
}

/** lore-api's reason, with what the plan still lacks where a refused approval names it. */
function whyOf(refused: { detail: string; body?: string }): string {
  const lacks = problemsOf(refused.body).map(
    (problem) => `${problem.slot ?? "plan"}: ${problem.message}`,
  );

  return lacks.length > 0
    ? `${refused.detail} (${lacks.join("; ")})`
    : refused.detail;
}

function problemsOf(
  body: string | undefined,
): Array<{ slot?: string; message: string }> {
  try {
    const { problems } = JSON.parse(body ?? "{}") as {
      problems?: Array<{ slot?: string; message: string }>;
    };

    return Array.isArray(problems) ? problems : [];
  } catch {
    return [];
  }
}
