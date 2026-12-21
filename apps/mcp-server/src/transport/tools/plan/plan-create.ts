import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { proxyToApi, textResult, type ProxyResult } from "../shared/deps.js";
import { proxyRefusal } from "../shared/render-proxied.js";
import { repoParam, withRepo, type ServerMode } from "../shared/repo-scope.js";
import { planPath } from "./plan-id.js";
import { withOnboardedRepo } from "./onboarded-repo.js";

// lore-api writes the signed-in person's GitHub login where a plan route names who acts (specs/mcp-gateway-sign-in FR-061).
const SIGNED_IN_PERSON = "@me";

// A record of the kinds, not planning-document's own list: importing it would pull a git dependency into the lean install (ADR-032).
const PLAN_KINDS = [
  "feature",
  "ui-change",
  "performance",
  "refactor",
  "incident-response",
] as const;

const CREATE_INPUT = {
  title: z.string().min(1).describe("A short title for the plan."),
  description: z
    .string()
    .min(1)
    .describe(
      "What the person already knows of the change, in their words, as Markdown. Written into the plan's intent.",
    ),
  type: z.enum(PLAN_KINDS).default("feature"),
  story_issue: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("The GitHub issue number of the plan's user story, if any."),
};

const PLAN_WRITE = {
  op: "creating a plan",
  subject: "the new plan",
  toolName: "lore_plan_create",
};

interface NewPlan {
  repo: string;
  title: string;
  description: string;
  type: (typeof PLAN_KINDS)[number];
  story_issue?: number;
}

/** The first step of planning from Claude: a plan with what its author already knows in its intent. It starts no planning run; the first draft is a step of its own. */
export function registerPlanCreateTool(server: McpServer, mode: ServerMode) {
  server.tool(
    "lore_plan_create",
    `Creates a plan in a repository as the signed-in person: the description becomes the plan's intent, and story_issue links its user story. Starts no planning run and costs nothing; the plan waits as a draft. Answers the new plan's id for lore_plan_read.`,
    { ...CREATE_INPUT, repo: repoParam(mode) },
    (args) => withRepo(args, mode, createPlan),
  );
}

function createPlan(asked: NewPlan) {
  return withOnboardedRepo(asked.repo, (repo) => create({ ...asked, repo }));
}

// One attempt: lore-api makes a new plan on every call, so a retry after an answer that got lost would make the plan twice.
const ONCE = { timeoutMs: 15_000, maxAttempts: 1 };

async function create(plan: NewPlan) {
  const { repo, title, type } = plan;
  const created = await proxyToApi(
    "/api/plans",
    { repo, title, type, createdBy: SIGNED_IN_PERSON },
    ONCE,
  );

  if (!created.ok) {
    return unmade(plan, created);
  }
  const id = idOf(created.body);
  const missing = await fill(id, plan);

  return textResult(
    missing.length > 0
      ? `Created plan ${id} in ${plan.repo}, but ${missing.join(", and ")}. Read it with lore_plan_read and add what is missing; do not create it again.`
      : `Created plan ${id} in ${plan.repo} as a draft, with the description in its intent. Read it with lore_plan_read.`,
  );
}

/** A refusal made nothing; an answer that never came may have, so the person is sent to the list before trying again. */
function unmade(plan: NewPlan, refused: Extract<ProxyResult, { ok: false }>) {
  const answered = refused.reason !== "unreachable" || "status" in refused;

  return answered
    ? proxyRefusal(refused, PLAN_WRITE)
    : textResult(
        `Lore did not answer whether the plan "${plan.title}" was created (${detailOf(refused)}). Check lore_plan_list for ${plan.repo} before creating it again.`,
      );
}

function idOf(body: string): string {
  return (JSON.parse(body) as { meta: { id: string } }).meta.id;
}

/** Writes the intent, then the story; answers each part that did not arrive, so a half-made plan is named whole and not created twice. */
async function fill(id: string, plan: NewPlan): Promise<string[]> {
  // The description goes in whole, as from the web UI: lore-api's own Markdown reading splits paragraphs and keeps a code block with a blank line in one piece.
  const seeded = await proxyToApi(planPath(id, "agent-edits"), {
    actor: SIGNED_IN_PERSON,
    ops: [intentOf(plan.description)],
  });
  const story = plan.story_issue;

  if (!seeded.ok) {
    return [
      `its intent was not written (${detailOf(seeded)})`,
      ...(story === undefined
        ? []
        : [`its user story #${story} is not linked`]),
    ];
  }

  return story === undefined ? [] : storyMissing(id, story);
}

function intentOf(description: string) {
  return { op: "set-section-text", slot: "intent", paragraphs: [description] };
}

async function storyMissing(id: string, issueNumber: number) {
  const saved = await proxyToApi(planPath(id, "story"), {
    issueNumber,
    setBy: SIGNED_IN_PERSON,
  });

  return saved.ok
    ? []
    : [`its user story #${issueNumber} was not linked (${detailOf(saved)})`];
}

function detailOf(refused: Extract<ProxyResult, { ok: false }>): string {
  return "detail" in refused ? refused.detail : refused.reason;
}
