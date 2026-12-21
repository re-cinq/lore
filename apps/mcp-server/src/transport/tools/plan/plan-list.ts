import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { proxyGetApi, textResult } from "../shared/deps.js";
import { proxyRefusal } from "../shared/render-proxied.js";
import { repoParam, withRepo, type ServerMode } from "../shared/repo-scope.js";
import { apiAnswer, type ApiAnswer } from "../../api/api-types.js";
import { withOnboardedRepo } from "./onboarded-repo.js";

const PLANS_PATH = "/api/repos/{owner}/{repo}/plans";

type Plans = ApiAnswer<typeof PLANS_PATH>;

const PLANS_READ = {
  op: "listing plans",
  subject: "plans",
  toolName: "lore_plan_list",
};

/** The list half of finding a plan: a person names a repository and gets the ids the other plan tools take. */
export function registerPlanListTool(server: McpServer, mode: ServerMode) {
  server.tool(
    "lore_plan_list",
    `Lists a repository's plans, one line each: id [status] kind "title" (who created it, when it last changed). Pass an id to lore_plan_read. Starts no run.`,
    { repo: repoParam(mode) },
    (args) =>
      withRepo(args, mode, ({ repo }) => withOnboardedRepo(repo, listPlans)),
  );
}

async function listPlans(repo: string) {
  const proxied = await proxyGetApi(`/api/repos/${repo}/plans`);

  if (!proxied.ok) {
    return proxyRefusal(proxied, PLANS_READ);
  }

  return renderPlans(repo, apiAnswer(PLANS_PATH, proxied.body));
}

function renderPlans(repo: string, { plans }: Plans) {
  if (plans.length === 0) {
    return textResult(`${repo} has no plans yet. lore_plan_create starts one.`);
  }

  return textResult(
    plans
      .map(
        (plan) =>
          `${plan.id} [${plan.status}] ${plan.type} "${plan.title}" (${plan.createdBy}, ${plan.updatedAt})`,
      )
      .join("\n"),
  );
}
