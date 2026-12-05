// The fake Lore's organization routes: the repositories it holds, memory, episodes, runs and line starts.

import { enforceTrue } from "../lore-error.js";
import type { AnswerOf, OperationOf, RequestOf } from "../operations.js";
import { refuse } from "./refusal.js";
import { limitOf, route, scoreOf, type Call } from "./route.js";
import {
  repoIn,
  type FakeState,
  type RepoState,
  type StoredRun,
} from "./state.js";

type RunArgs = AnswerOf<
  OperationOf<"/api/assembly-runs/{id}", "get">
>["line"]["args"];
type MemoryBody = RequestOf<OperationOf<"/api/memory", "post">>["body"];
type Write = Extract<MemoryBody, { action: "write" }>;
type Search = Extract<MemoryBody, { action: "search" }>;

const DEFAULT_HITS = 10;
const MAX_RUNS = 100;
const MAX_PROJECTS = 100;

function written(state: FakeState, { key, value, agent_id = "fake" }: Write) {
  const known = state.memories.find((memory) => memory.key === key);
  const version = (known?.version ?? 0) + 1;

  state.memories = [
    ...state.memories.filter((memory) => memory !== known),
    { key, value, agent_id, version },
  ];

  return { key, version, agent_id, created_at: state.now() };
}

function hits(
  { memories }: FakeState,
  { query, limit = DEFAULT_HITS }: Search,
) {
  return memories
    .map(({ key, value, agent_id }) => ({
      key,
      value,
      score: scoreOf(query, `${key} ${value}`),
      agent_id,
      source: "memory" as const,
    }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

function runOf({ state, params }: Call): StoredRun {
  const run = state.runs.find(({ id }) => id === params.id);

  enforceTrue(run, refuse(404), `run ${params.id} not found`);

  return run;
}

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

const memoryRoutes = [
  route("post", "/api/memory", ({ state, body }) => {
    if (body.action === "write") {
      return written(state, body);
    }
    enforceTrue(
      body.action === "search",
      refuse(501),
      `the fake Lore does not serve the memory action ${body.action}`,
    );

    return hits(state, body);
  }),
  route("post", "/api/episode", ({ state }) => ({
    status: "ok",
    episode_id: state.nextId("episode"),
  })),
];

const runRoutes = [
  route("get", "/api/floor-runs", ({ state, query }) => {
    const wanted = (field: "repo" | "status" | "line") => (run: StoredRun) =>
      query.get(field) === null || run[field] === query.get(field);

    const { runs } = state;

    return {
      runs: runs
        .filter(wanted("repo"))
        .filter(wanted("status"))
        .filter(wanted("line"))
        .slice(0, limitOf(query, MAX_RUNS))
        .map(rowOf),
      next_cursor: null,
    };
  }),
  route("get", "/api/assembly-runs/{id}", (call) => {
    const run = runOf(call);

    return {
      line: lineOf(run),
      definitionKnown: false,
      nodes: run.nodes.map((node) => visitOf(run, node)),
    };
  }),
  route("get", "/api/assembly-runs/{id}/nodes/{name}/logs", (call) => {
    const node = runOf(call).nodes.find(
      ({ name }) => name === call.params.name,
    );

    enforceTrue(node, refuse(404), `node ${call.params.name} not found`);

    return {
      available: true,
      logs: node.logs,
      phase: node.outcome ?? "running",
      podName: null,
      archived: false,
    };
  }),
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
      };

      state.runs.push(run);

      return { run: startedOf(run), joined: false };
    },
  ),
];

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

function named({ name: fullName, team, onboardedAt }: RepoState) {
  const [owner, name] = fullName.split("/");

  return {
    full_name: fullName,
    owner,
    name,
    team,
    onboarded_at: onboardedAt,
    last_ingested_at: null,
    onboarding_pr_merged: true,
  };
}

const projectRoutes = [
  route("get", "/api/repos/onboarded", ({ state, query }) => {
    const limit = Math.min(limitOf(query, MAX_PROJECTS), MAX_PROJECTS);
    const offset = Number(query.get("offset") ?? 0);

    enforceTrue(
      Number.isInteger(offset) && offset >= 0,
      refuse(400),
      "offset must be a whole number, 0 or more",
    );
    const held = [...state.repos.values()];

    return {
      repos: held.slice(offset, offset + limit).map(named),
      total: held.length,
      limit,
      offset,
    };
  }),
];

export const orgRoutes = [...projectRoutes, ...memoryRoutes, ...runRoutes];
