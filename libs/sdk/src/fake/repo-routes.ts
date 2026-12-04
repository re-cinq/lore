// The fake Lore's routes over one repository's context, tasks, loops, plans and traceability documents.

import { enforceTrue } from "../lore-error.js";
import { refuse } from "./refusal.js";
import { REPO, limitOf, repoOf, route, type Call } from "./route.js";
import { LOOP_KEYS, type LoopKey } from "./seed.js";
import { repoIn, type LoopState, type RepoState } from "./state.js";

type Plan = RepoState["plans"][number];

function loopKeyOf({ params }: Call): LoopKey {
  const key = params.key as LoopKey;

  enforceTrue(LOOP_KEYS.includes(key), refuse(400), `unknown loop ${key}`);

  return key;
}

function loopRow(key: LoopKey, { enabled, paused }: LoopState) {
  return {
    key,
    label: key,
    description: `The ${key} loop`,
    enabled,
    paused: paused && { ...paused, run_id: null, until: null },
    held: null,
  };
}

function planOf(call: Call): Plan {
  const plan = repoOf(call).plans.find(({ id }) => id === call.params.id);

  enforceTrue(plan, refuse(404), `plan ${call.params.id} not found`);

  return plan;
}

function approved(plan: Plan, repo: string, approvedBy: string, at: string) {
  return {
    schemaVersion: 1 as const,
    ...plan,
    repo,
    templateVersion: 1,
    approval: {
      mode: "manual" as const,
      approvedBy,
      approvedAt: at,
      version: 1,
    },
    version: 1,
    updatedAt: at,
  };
}

const loopRoutes = [
  route("get", `${REPO}/loops`, (call) => {
    const { loops } = repoOf(call);

    return { loops: LOOP_KEYS.map((key) => loopRow(key, loops[key])) };
  }),
  route("put", `${REPO}/loops/{key}`, (call) => {
    const key = loopKeyOf(call);
    const { enabled } = call.body;

    repoOf(call).loops[key] = { enabled, paused: null };

    return { ok: true, key, enabled };
  }),
  route("delete", `${REPO}/loops/{key}/pause`, (call) => {
    const key = loopKeyOf(call);

    const { loops } = repoOf(call);

    loops[key] = { ...loops[key], paused: null };

    return { ok: true, key, rerun_run_id: null };
  }),
  route(
    "post",
    `${REPO}/loops/implementation/tickets/{issue}/start`,
    (call) => {
      const number = Number(call.params.issue);
      const issue = repoOf(call).issues.find((one) => one.number === number);

      enforceTrue(issue, refuse(400), `issue #${call.params.issue} not found`);
      enforceTrue(issue.state === "open", refuse(409), "issue_closed");

      return { ok: true, issue_number: number };
    },
  ),
];

const planRoutes = [
  route("get", `${REPO}/plans`, (call) => {
    const at = call.state.now();

    return {
      plans: repoOf(call).plans.map((plan) => ({
        ...plan,
        version: 1,
        updatedAt: at,
      })),
    };
  }),
  route("post", `${REPO}/plans/{id}/approve`, (call) => {
    const plan = planOf(call);

    enforceTrue(
      plan.status === "draft" || plan.status === "in-review",
      refuse(409),
      `plan ${plan.id} is ${plan.status}`,
    );
    plan.status = "approved";

    return approved(
      plan,
      repoOf(call).name,
      call.body.approvedBy,
      call.state.now(),
    );
  }),
];

const contextRoutes = [
  route("post", "/api/context", ({ state, body }) => {
    enforceTrue(body.repo, refuse(400), "repo is required");

    return { text: repoIn(state, body.repo).context, builder: "on" };
  }),
  route("get", "/api/repo-tasks", ({ state, query }) => {
    const repo = query.get("repo");

    enforceTrue(repo, refuse(400), "repo is required");
    const { tasks } = repoIn(state, repo);

    return { tasks: tasks.slice(0, limitOf(query, tasks.length)) };
  }),
  route("get", `${REPO}/trace/{kind}`, (call) => {
    const { specs } = repoOf(call);

    if (call.params.kind === "specs") {
      return { specs: specs.map((spec) => spec.filePath) };
    }
    enforceTrue(
      call.params.kind === "document",
      refuse(501),
      `the fake Lore does not serve the trace kind ${call.params.kind}`,
    );
    const path = call.query.get("path");
    const document = specs.find((spec) => spec.filePath === path);

    enforceTrue(document, refuse(404), "not found");

    return document;
  }),
];

export const repoRoutes = [...loopRoutes, ...planRoutes, ...contextRoutes];
