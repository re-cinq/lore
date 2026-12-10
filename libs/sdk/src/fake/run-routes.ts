// The fake Lore's run routes: the floor's run list, a run, a station's logs and line starts.

import { enforceTrue } from "../lore-error.js";
import type { AnswerOf, OperationOf } from "../operations.js";
import { refuse } from "./refusal.js";
import { limitOf, route } from "./route.js";
import { repoIn, runIn, type StoredRun } from "./state.js";
import { visitRoutes } from "./visit-routes.js";

type RunArgs = AnswerOf<
  OperationOf<"/api/assembly-runs/{id}", "get">
>["line"]["args"];

const MAX_RUNS = 100;
const OPEN_STATUSES = ["queued", "running"];

/** What a run list row and a run carry that the fake never fills. */
const UNSET_ROW = {
  task_id: null,
  branch: null,
  subject_key: null,
  reason: null,
  started_at: null,
  finished_at: null,
  args_pr_number: null,
  spec_plan_summary: null,
  pr_url: null,
  task_pr_number: null,
  issue_url: null,
  issue_number: null,
  created_by: null,
  cost_usd: null,
};
const UNSET_LINE = {
  taskId: null,
  branch: null,
  subjectKey: null,
  reason: null,
  blueprintHash: null,
  graph: null,
  resumedFromRunId: null,
  resumedFromNodeId: null,
  inheritedNodeCount: 0,
  startedAt: null,
  finishedAt: null,
};

export const runRoutes = [
  route("get", "/api/floor-runs", ({ state, query }) => {
    const wanted = (field: "repo" | "status" | "line") => (run: StoredRun) =>
      query.get(field) === null || run[field] === query.get(field);
    const isOpen = (run: StoredRun) =>
      query.get("open") === null || OPEN_STATUSES.includes(run.status);
    const toRow =
      query.get("startItems") === "true" ? rowWithStartItems : rowOf;
    const { runs } = state;

    return {
      runs: runs
        .filter(wanted("repo"))
        .filter(wanted("status"))
        .filter(wanted("line"))
        .filter(isOpen)
        .slice(0, limitOf(query, MAX_RUNS))
        .map(toRow),
      next_cursor: null,
    };
  }),
  route("get", "/api/assembly-runs/{id}", ({ state, params }) => {
    const run = runIn(state, params.id);

    return {
      line: lineOf(run),
      definitionKnown: false,
      nodes: run.nodes.map((node) => visitOf(run, node)),
    };
  }),
  route(
    "get",
    "/api/assembly-runs/{id}/nodes/{name}/logs",
    ({ state, params }) => {
      const { nodes } = runIn(state, params.id);
      const node = nodes.find(({ name }) => name === params.name);

      enforceTrue(node, refuse(404), `node ${params.name} not found`);

      return {
        available: true,
        logs: node.logs,
        phase: node.outcome ?? "running",
        podName: null,
        archived: false,
      };
    },
  ),
  route(
    "post",
    "/api/floor/assembly-lines/{lineId}/start",
    ({ state, params, body }) => {
      const { name } = repoIn(state, ownerAndName(body.repo));
      const run: StoredRun = {
        id: state.nextId("run"),
        line: params.lineId,
        repo: name,
        status: "queued",
        outcome: null,
        nodes: [],
        createdAt: state.now(),
        startItems: body.startItems,
        bag: { ...body.startItems },
      };

      state.runs.push(run);

      return { run: startedOf(run), joined: false };
    },
  ),
  ...visitRoutes,
];

function rowOf(run: StoredRun) {
  return {
    ...UNSET_ROW,
    id: run.id,
    blueprint_name: run.line,
    definition_name: run.line,
    repo: run.repo,
    engine: "floor",
    status: run.status,
    outcome: run.outcome,
    created_at: run.createdAt,
    pipeline: run.nodes.map(({ name, outcome }) => ({
      node_id: name,
      state: outcome ?? "running",
    })),
  };
}

function rowWithStartItems(run: StoredRun) {
  return { ...rowOf(run), startItems: run.startItems };
}

function lineOf(run: StoredRun) {
  return {
    ...UNSET_LINE,
    id: run.id,
    blueprintName: run.line,
    repo: run.repo,
    args: run.startItems as RunArgs,
    status: run.status,
    outcome: run.outcome,
    createdAt: run.createdAt,
  };
}

function visitOf(
  run: StoredRun,
  { name, outcome }: StoredRun["nodes"][number],
) {
  return {
    nodeId: name,
    iteration: 1,
    outcome,
    agentCrName: null,
    commitSha: null,
    startedAt: run.createdAt,
    finishedAt: null,
    type: null,
    promptRef: null,
    route: null,
    station: name,
    stationInherited: false,
  };
}

/** A line start names its repository as the floor does, `github.com/owner/name`; the seed names it `owner/name`. */
function ownerAndName(floorRepo: string): string {
  return floorRepo.split("/").slice(-2).join("/");
}

function startedOf(run: StoredRun) {
  return {
    id: run.id,
    lineId: run.line,
    lineHash: "fake",
    repo: run.repo,
    subjectKey: null,
    startItems: run.startItems,
    outcome: null,
    reason: null,
    createdAt: run.createdAt,
    finishedAt: null,
  };
}
