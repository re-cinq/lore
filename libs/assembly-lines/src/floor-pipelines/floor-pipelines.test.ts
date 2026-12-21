import { readdirSync, readFileSync } from "node:fs";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { describe, it, expect } from "vitest";
import { parse } from "yaml";
import {
  shippedFloorAgents,
  withAgentDefinitions,
} from "@re-cinq/lore-shared/project/agents/pipeline-agents.js";
import { SPEC_QA_ROUNDS } from "@re-cinq/lore-shared/feature-planning/spec-qa.js";

interface Arg {
  kind: string;
  subject?: boolean;
}

interface Edge {
  from: string;
  to: string;
  on: string;
  iteration_max?: number;
  park?: boolean;
}

interface Need {
  name: string;
  kind: string;
  path?: string;
  access?: string;
  optional?: boolean;
}

interface Station {
  kind: string;
  description?: string;
  agent_definition?: string;
  result_required?: boolean;
  conversation?: string;
  conversation_key?: string;
  outcomes: string[];
  needs: Need[];
  produces: Array<{
    name: string;
    kind: string;
    path?: string;
    enum?: string[];
  }>;
}

interface AgentSettings {
  model: string;
  prices?: Record<
    string,
    {
      input_per_million: number;
      output_per_million: number;
      cache_read_per_million?: number;
    }
  >;
  prompt: string;
  config: {
    env: Record<string, string>;
    max_turns?: number;
    pod_resources: {
      requests: Record<string, string>;
      limits: Record<string, string>;
    };
  };
}

interface Pipeline {
  line: {
    id: string;
    entry: string;
    exit: string;
    fail?: string;
    start?: { on: string[] };
    files?: Record<string, string>;
    args: Record<string, Arg>;
    nodes: {
      id: string;
      station?: string;
      fanout?: { over: string; to: string };
      bind?: Record<string, string>;
    }[];
    edges: Edge[];
  };
  stations: Record<string, Station>;
  agent_definitions?: Record<string, { settings: AgentSettings }>;
}

const PIPELINES = loadPipelines();
const DEFAULT_AGENTS = shippedFloorAgents();

const REPAIRS = ["repair-build", "fix-ci"];

const LOOP_WAIT = {
  kind: "human",
  produces: [
    { name: "ci_feedback_sha", kind: "value" },
    { name: "ci_failed_checks", kind: "value" },
    { name: "ci_failure_summary", kind: "value" },
    { name: "round_brief", kind: "file" },
  ],
};

const ROUND_BRIEF = {
  name: "round_brief",
  kind: "file",
  path: "round-brief.md",
  optional: true,
};

const ONBOARD_AGENT_NEEDS = [
  { name: "target", kind: "git", path: "target", access: "write" },
  { name: "ticket", kind: "file", path: "ticket.md" },
];

describe("the floor pipelines shipped in this folder", () => {
  it("ships exactly the pipelines auto-merge, code-review, code-review-recheck, code-review-reply, daily-digest, implementation-loop, issue-triage, lore-run-settled, merge, onboard, plan-approve, plan-create, plan-prototype, plan-refine, plan-validate, release, spec-tickets, spec-upkeep and weekly-changelog", () => {
    expect(
      [...PIPELINES.values()].map((pipeline) => pipeline.line.id).sort(),
    ).toEqual([
      "auto-merge",
      "code-review",
      "code-review-recheck",
      "code-review-reply",
      "daily-digest",
      "implementation-loop",
      "issue-triage",
      "lore-run-settled",
      "merge",
      "onboard",
      "plan-approve",
      "plan-create",
      "plan-prototype",
      "plan-refine",
      "plan-validate",
      "release",
      "spec-tickets",
      "spec-upkeep",
      "weekly-changelog",
    ]);
  });

  it("walks spec-tickets from load-tickets through decompose, verify-implementation, dedupe and issues to issue-coverage and done, keyed on the run key", () => {
    const { line } = pipelineOf("spec-tickets");
    const forward = line.edges
      .filter((edge) => edge.on === "success")
      .map((edge) => `${edge.from}>${edge.to}`);

    expect(line.entry).toBe("load-tickets");
    expect(forward).toEqual([
      "load-tickets>decompose",
      "decompose>verify-implementation",
      "verify-implementation>dedupe",
      "dedupe>issues",
      "issues>issue-coverage",
      "issue-coverage>done",
    ]);
    expect(line.args["key"]).toMatchObject({ subject: true });
  });
  it("hands spec-tickets-decompose its last decomposition, the coverage round and the tickets filed before as files its prompt names", () => {
    const decompose =
      pipelineOf("spec-tickets").stations["spec-tickets-decompose"];
    const prompt = promptOnOneLine("spec-tickets-decompose");

    expect({
      decomposition: needOf(decompose, "decomposition"),
      coverage: needOf(decompose, "issue_coverage"),
      existing: needOf(decompose, "existing_tickets"),
      named: [
        prompt.includes("/workspace/decomposition.json"),
        prompt.includes("/workspace/issue-coverage.md"),
        prompt.includes("{existing_tickets_path}"),
      ],
    }).toEqual({
      named: [true, true, true],
      decomposition: {
        name: "decomposition",
        kind: "file",
        path: "decomposition.json",
        optional: true,
      },
      coverage: {
        name: "issue_coverage",
        kind: "file",
        path: "issue-coverage.md",
        optional: true,
      },
      existing: {
        name: "existing_tickets",
        kind: "file",
        path: "existing-tickets.json",
      },
    });
  });

  it("hands the lines spec-tickets-load settles at the merge to decompose as a file its prompt names, and to verify, both optional", () => {
    const { stations } = pipelineOf("spec-tickets");
    const load = stations["spec-tickets-load"];
    const prompt = promptOnOneLine("spec-tickets-decompose");

    expect({
      merge: needOf(load, "merge_sha"),
      listed: load.produces,
      decompose: needOf(
        stations["spec-tickets-decompose"],
        "settled_statements",
      ),
      verify: needOf(stations["spec-tickets-verify"], "settled_statements"),
      named: prompt.includes("/workspace/settled-statements.json"),
    }).toMatchObject({
      merge: { name: "merge_sha", kind: "value" },
      listed: [
        {
          name: "existing_tickets",
          kind: "file",
          path: "existing-tickets.json",
        },
        {
          name: "settled_statements",
          kind: "file",
          path: "settled-statements.json",
        },
      ],
      decompose: {
        name: "settled_statements",
        kind: "file",
        path: "settled-statements.json",
        optional: true,
      },
      verify: { name: "settled_statements", kind: "file", optional: true },
      named: true,
    });
  });

  it("runs spec-tickets-decompose on claude-sonnet-5-5", () => {
    expect(
      pipelineOf("spec-tickets").agent_definitions!["spec-tickets-decompose"]!
        .settings.model,
    ).toBe("claude-sonnet-5-5");
  });

  it("tells spec-tickets-decompose to pass repo on every lore call", () => {
    expect(
      promptOnOneLine("spec-tickets-decompose").includes(
        "Pass `repo` (the owner/name your task names above) on every `lore_*` call",
      ),
    ).toBe(true);
  });

  it("tells the spec-tickets decompose agent to search open and closed tickets with lore_search_tickets before proposing one", () => {
    expect(
      promptOnOneLine("spec-tickets-decompose").includes(
        "Before you propose a new task, call `lore_search_tickets` with `repo`, the task's intent as `query` and `state: all`",
      ),
    ).toBe(true);
  });

  it("tells the triage decompose agent to search open and closed tickets with lore_search_tickets before proposing one", () => {
    expect(
      promptOnOneLine("triage-decompose").includes(
        "Before you propose a task, call `lore_search_tickets` with `repo`, the task's intent as `query` and `state: all`",
      ),
    ).toBe(true);
  });

  it("walks implementation-loop from sync-start through done-check, brief, dod, open-pr, tdd-round, await-ci, test-review, ready-for-review, sync-final, mark-ready and await-pr to done", () => {
    const { line } = pipelineOf("implementation-loop");
    const forward = line.edges
      .filter((edge) => edge.on === "success" && !REPAIRS.includes(edge.from))
      .map((edge) => `${edge.from}>${edge.to}`);

    expect(line.entry).toBe("sync-start");
    expect(forward).toEqual([
      "sync-start>done-check",
      "sync-start-rebase>done-check",
      "done-check>brief",
      "brief>dod",
      "dod>open-pr",
      "open-pr>tdd-round",
      "tdd-round>await-ci",
      "test-wrong-check>dod",
      "await-ci>test-review",
      "test-review>ready-for-review",
      "ready-for-review>sync-final",
      "sync-final>mark-ready",
      "sync-final-rebase>mark-ready",
      "mark-ready>await-pr",
      "await-pr>done",
      "sync-pr>await-pr",
      "sync-pr-rebase>await-pr",
      "fix-review>reply-threads",
      "reply-threads>await-pr",
    ]);
  });

  it("gives the loop twelve rounds and two repairs on a red await-ci, the await-pr router's budgets of six conflict rebases, twenty behind syncs, eight CI reruns and eight review fixes", () => {
    const { line } = pipelineOf("implementation-loop");
    const budgets = line.edges
      .filter((edge) => ["await-ci", "await-pr", "sync-pr"].includes(edge.from))
      .filter((edge) => edge.iteration_max !== undefined)
      .map(
        (edge) =>
          `${edge.from}>${edge.to} on ${edge.on}: ${edge.iteration_max}`,
      );

    expect(budgets).toEqual([
      "await-ci>tdd-round on changes_requested: 12",
      "await-ci>repair-build on failed: 2",
      "await-ci>dod on test_broken: 2",
      "await-pr>sync-pr-rebase on conflicting: 6",
      "await-pr>sync-pr on behind: 20",
      "await-pr>rerun-ci on ci_red: 8",
      "await-pr>fix-review on review: 8",
      "sync-pr>sync-pr-rebase on changes_requested: 6",
      "sync-pr>sync-pr on failed: 1",
    ]);
  });

  it("sends every verdict of repair-build back to await-ci and of fix-ci back to await-pr, so the build judges the repair", () => {
    const { line } = pipelineOf("implementation-loop");
    const back = REPAIRS.flatMap((repair) => edgesOn(line, repair))
      .filter((edge) => edge.on !== "failed")
      .map((edge) => `${edge.from}>${edge.to} on ${edge.on}`);

    expect(back).toEqual([
      "repair-build>await-ci on success",
      "repair-build>await-ci on changes_requested",
      "fix-ci>await-pr on success",
      "fix-ci>await-pr on changes_requested",
    ]);
  });

  it("ends a loop run at done on an already-done verdict, a dod scoping verdict and await-pr's unresolved threads, and retries every other failed station once", () => {
    const { line } = pipelineOf("implementation-loop");
    const toExit = line.edges
      .filter((edge) => edge.to === "done" && edge.on !== "success")
      .map((edge) => `${edge.from} on ${edge.on}`);
    const retried = line.edges
      .filter((edge) => edge.on === "failed" && edge.from === edge.to)
      .map((edge) => `${edge.from}:${edge.iteration_max}`);

    expect(toExit).toEqual([
      "done-check on changes_requested",
      "dod on changes_requested",
      "dod on story_unclear",
      "dod on rule_unclear",
      "dod on decision_needed",
      "await-pr on failed",
    ]);
    expect(retried).toEqual([
      "sync-start:1",
      "sync-start-rebase:1",
      "dod:1",
      "open-pr:1",
      "tdd-round:1",
      "repair-build:1",
      "ready-for-review:1",
      "sync-final:1",
      "sync-final-rebase:1",
      "mark-ready:1",
      "sync-pr:1",
      "sync-pr-rebase:1",
      "fix-ci:1",
      "fix-review:1",
    ]);
  });

  it("checks the branch against main before the first agent, before the pull request leaves draft and before a red ready pull request is repaired, and rebases only a branch that is behind", () => {
    const { line } = pipelineOf("implementation-loop");
    const checks = line.nodes.filter(
      (node) => node.station === "loop-sync-check",
    );
    const behind = edgesOn(line, "sync-start")
      .concat(edgesOn(line, "sync-final"), edgesOn(line, "sync-pr"))
      .filter((edge) => edge.on === "changes_requested")
      .map((edge) => `${edge.from}>${edge.to}`);

    expect(checks.map((node) => node.id)).toEqual([
      "sync-start",
      "sync-final",
      "sync-pr",
    ]);
    expect(behind).toEqual([
      "sync-start>sync-start-rebase",
      "sync-final>sync-final-rebase",
      "sync-pr>sync-pr-rebase",
    ]);
  });

  it("routes await-pr to done, sync-pr-rebase, sync-pr, rerun-ci, fix-review and done by outcome, and gives rerun-ci, fix-review and reply-threads their outcomes, edges and needs", () => {
    const { line, stations } = pipelineOf("implementation-loop");
    const routes = (from: string) =>
      edgesOn(line, from).map(
        ({ on, to, iteration_max }) =>
          `${on}>${to}${iteration_max === undefined ? "" : ` x${iteration_max}`}`,
      );
    const shape = (name: string) => ({
      kind: stations[name].kind,
      agent_definition: stations[name].agent_definition,
      outcomes: stations[name].outcomes,
      needs: stations[name].needs.map((need) => need.name),
      produces: stations[name].produces.map((output) => output.name),
    });

    expect({
      awaitPr: routes("await-pr"),
      syncPr: routes("sync-pr"),
      syncPrRebase: routes("sync-pr-rebase"),
      rerunCi: routes("rerun-ci"),
      fixCi: routes("fix-ci"),
      fixReview: routes("fix-review"),
      replyThreads: routes("reply-threads"),
      awaitPrOutcomes: stations["loop-await-pr"].outcomes,
      rerunCiStation: shape("loop-rerun-ci"),
      fixReviewStation: shape("loop-fix-review"),
      replyThreadsStation: shape("loop-reply-threads"),
      fixReviewTarget: needOf(stations["loop-fix-review"], "target"),
      fixReviewBrief: needOf(stations["loop-fix-review"], "round_brief"),
      rerunCiTarget: needOf(stations["loop-rerun-ci"], "target"),
      replyThreadsTarget: needOf(stations["loop-reply-threads"], "target"),
    }).toEqual({
      awaitPr: [
        "success>done",
        "conflicting>sync-pr-rebase x6",
        "behind>sync-pr x20",
        "ci_red>rerun-ci x8",
        "review>fix-review x8",
        "failed>done",
      ],
      syncPr: [
        "rebased>await-pr",
        "success>await-pr",
        "changes_requested>sync-pr-rebase x6",
        "failed>sync-pr x1",
      ],
      syncPrRebase: ["success>await-pr", "failed>sync-pr-rebase x1"],
      rerunCi: ["rerun>await-pr", "changes_requested>fix-ci", "failed>fix-ci"],
      fixCi: [
        "success>await-pr",
        "changes_requested>await-pr",
        "failed>fix-ci x1",
      ],
      fixReview: [
        "success>reply-threads",
        "changes_requested>reply-threads",
        "failed>fix-review x1",
      ],
      replyThreads: ["success>await-pr", "failed>await-pr"],
      awaitPrOutcomes: [
        "success",
        "conflicting",
        "behind",
        "ci_red",
        "review",
        "failed",
      ],
      rerunCiStation: {
        kind: "service",
        agent_definition: undefined,
        outcomes: ["rerun", "changes_requested", "failed"],
        needs: ["target"],
        produces: [],
      },
      fixReviewStation: {
        kind: "agent",
        agent_definition: "loop-fix-review",
        outcomes: ["success", "changes_requested", "failed"],
        needs: ["target", "ticket", "round_brief"],
        produces: ["thread_replies"],
      },
      replyThreadsStation: {
        kind: "service",
        agent_definition: undefined,
        outcomes: ["success", "failed"],
        needs: ["target", "thread_replies"],
        produces: [],
      },
      fixReviewTarget: {
        name: "target",
        kind: "git",
        path: "target",
        access: "write",
      },
      fixReviewBrief: ROUND_BRIEF,
      rerunCiTarget: {
        name: "target",
        kind: "git",
        path: "target",
        access: "read",
      },
      replyThreadsTarget: {
        name: "target",
        kind: "git",
        path: "target",
        access: "read",
      },
    });
  });

  it("sends a rebased red pull request back to await-pr, so CI judges the rebased head before any repair", () => {
    const { line } = pipelineOf("implementation-loop");

    expect(
      edgesOn(line, "sync-pr-rebase").map(
        (edge) => `${edge.from}>${edge.to} on ${edge.on}`,
      ),
    ).toEqual([
      "sync-pr-rebase>await-pr on success",
      "sync-pr-rebase>sync-pr-rebase on failed",
    ]);
  });

  it("keys a loop run on backlog, so a repository works one ticket at a time, and takes the task and the ticket beside it", () => {
    const { line } = pipelineOf("implementation-loop");

    expect(subjectsOf(line)).toEqual(["backlog"]);
    expect(Object.keys(line.args)).toEqual([
      "started_by",
      "repo",
      "backlog",
      "task_id",
      "ticket",
    ]);
  });

  it("has open-spec-pr read the spec plan and produce spec_path as a value beside pr_url", () => {
    const { stations } = pipelineOf("plan-approve");
    const openSpecPr = stations["open-spec-pr"];

    expect({
      openSpecPrReads: needOf(openSpecPr, "spec_plan")?.kind,
      openSpecPrProduces: openSpecPr.produces,
    }).toMatchObject({
      openSpecPrReads: "file",
      openSpecPrProduces: [
        { name: "pr_url", kind: "value" },
        { name: "spec_path", kind: "value" },
      ],
    });
  });

  it("makes both loop waits human stations that produce the three CI values and the round brief as a file, await-ci the dod feedback beside them and await-pr the people's reviews its brief hands the fix", () => {
    const { stations } = pipelineOf("implementation-loop");
    const waits = ["loop-await-ci", "loop-await-pr"].map((name) => ({
      kind: stations[name].kind,
      produces: stations[name].produces,
    }));

    expect(waits).toMatchObject([
      {
        ...LOOP_WAIT,
        produces: [
          ...LOOP_WAIT.produces,
          { name: "dod_feedback", kind: "file" },
        ],
      },
      {
        ...LOOP_WAIT,
        produces: [
          LOOP_WAIT.produces[0],
          { name: "review_feedback_sha", kind: "value" },
          ...LOOP_WAIT.produces.slice(1, 3),
          { name: "people_review_ids", kind: "value" },
          { name: "round_brief", kind: "file" },
        ],
      },
    ]);
  });

  it("sends an acceptance test that could not run from await-ci, and one a round names as wrong through test-wrong-check, back to dod twice at most, handing dod the feedback as dod-feedback.md", () => {
    const { line, stations } = pipelineOf("implementation-loop");
    const route = (from: string, on: string) => {
      const edge = line.edges.find(
        (candidate) => candidate.from === from && candidate.on === on,
      );

      return { to: edge?.to, iteration_max: edge?.iteration_max };
    };

    expect({
      broken: route("await-ci", "test_broken"),
      wrong: route("tdd-round", "test_wrong"),
      accepted: route("test-wrong-check", "success"),
      refused: route("test-wrong-check", "failed"),
      dodNeed: needOf(stations["loop-dod"], "dod_feedback"),
      gateNeeds: stations["loop-test-wrong-check"].needs.map(
        (need) => need.name,
      ),
    }).toEqual({
      broken: { to: "dod", iteration_max: 2 },
      wrong: { to: "test-wrong-check", iteration_max: undefined },
      accepted: { to: "dod", iteration_max: 2 },
      refused: { to: "tdd-round", iteration_max: 1 },
      dodNeed: {
        name: "dod_feedback",
        kind: "file",
        path: "dod-feedback.md",
        optional: true,
      },
      gateNeeds: ["target", "tdd_test_wrong"],
    });
  });

  it("hands tdd-round, repair-build and fix-ci the round brief as the optional file round-brief.md", () => {
    const { stations } = pipelineOf("implementation-loop");
    const briefs = ["loop-tdd-round", "loop-repair-build", "loop-fix-ci"].map(
      (name) => needOf(stations[name], "round_brief"),
    );

    expect(briefs).toEqual([ROUND_BRIEF, ROUND_BRIEF, ROUND_BRIEF]);
  });

  it("has ready-for-review produce the description as a file with a title and coverage, each an optional need of mark-ready", () => {
    const { stations } = pipelineOf("implementation-loop");
    const produced = stations["loop-ready-for-review"].produces.map(
      (made) => made.name,
    );
    const optional = stations["loop-mark-ready"].needs
      .filter((need) => need.optional)
      .map((need) => need.name);

    expect(produced).toEqual(["pr_body", "pr_title", "issue_coverage"]);
    expect(optional).toEqual([
      "issue_number",
      "pr_body",
      "pr_title",
      "issue_coverage",
    ]);
  });

  it("tells every loop agent the ticket's path and to work inside /workspace/target, and names no value an agent's extras cannot produce", () => {
    const { stations, agent_definitions: agents } = pipelineOf(
      "implementation-loop",
    );
    const prompts = Object.values(agents!).map(
      (agent) => agent.settings.prompt,
    );
    const reported = prompts.flatMap((prompt) =>
      [...prompt.matchAll(/"extras":\{"([a-z_]+)"/g)].map((match) => match[1]),
    );
    const declared = Object.values(stations).flatMap((station) =>
      station.produces.map((made) => made.name),
    );

    expect(prompts.every((prompt) => prompt.includes("{ticket_path}"))).toBe(
      true,
    );
    expect(
      prompts.every((prompt) => prompt.includes("cd /workspace/target")),
    ).toBe(true);
    expect(reported.filter((name) => !declared.includes(name))).toEqual([]);
  });

  it("tells the round and the repair to read /workspace/round-brief.md for CI's verdict", () => {
    const prompt = (agent: string) =>
      pipelineOf("implementation-loop").agent_definitions![agent].settings
        .prompt;

    expect(prompt("loop-tdd-round")).toContain("/workspace/round-brief.md");
    expect(prompt("loop-fix-ci")).toContain("/workspace/round-brief.md");
  });

  it("leaves Lore's review findings to loop-fix-review, so loop-fix-ci's prompt names CI failures only", () => {
    const prompt = (agent: string) =>
      pipelineOf("implementation-loop").agent_definitions![agent].settings
        .prompt;
    const reviewSection = "Lore's review asked for changes";

    expect({
      fixCi: prompt("loop-fix-ci").includes(reviewSection),
      fixReview: prompt("loop-fix-review").includes(reviewSection),
    }).toEqual({ fixCi: false, fixReview: true });
  });

  it("reviews the loop's tests after a green await-ci: success and a failed review go to ready-for-review, missing tests go back to tdd-round twice at most", () => {
    const { line } = pipelineOf("implementation-loop");
    const route = (from: string, on: string) => {
      const edge = line.edges.find(
        (candidate) => candidate.from === from && candidate.on === on,
      );

      return { to: edge?.to, iteration_max: edge?.iteration_max };
    };

    expect({
      awaitCiSuccess: route("await-ci", "success"),
      reviewSuccess: route("test-review", "success"),
      reviewChangesRequested: route("test-review", "changes_requested"),
      reviewFailed: route("test-review", "failed"),
    }).toEqual({
      awaitCiSuccess: { to: "test-review", iteration_max: undefined },
      reviewSuccess: { to: "ready-for-review", iteration_max: undefined },
      reviewChangesRequested: { to: "tdd-round", iteration_max: 2 },
      reviewFailed: { to: "ready-for-review", iteration_max: undefined },
    });
  });

  it("hands tdd-round the review's test-gaps.md as an optional file and tells it to close those before any other facet", () => {
    const { stations, agent_definitions: agents } = pipelineOf(
      "implementation-loop",
    );
    const prompt = agents!["loop-tdd-round"].settings.prompt;

    expect({
      roundNeed: needOf(stations["loop-tdd-round"], "test_gaps"),
      reviewProduces: stations["loop-test-review"].produces.find(
        (made) => made.name === "test_gaps",
      ),
      namesFile: prompt.includes("/workspace/test-gaps.md"),
      closesFirst: prompt.includes("before any other facet"),
    }).toMatchObject({
      roundNeed: {
        name: "test_gaps",
        kind: "file",
        path: "test-gaps.md",
        optional: true,
      },
      reviewProduces: { name: "test_gaps", kind: "file", path: "test-gaps.md" },
      namesFile: true,
      closesFirst: true,
    });
  });

  it("walks spec-upkeep from detect-drift through detect-unlinked, update-specs, open-pr, await-ci and request-review to done", () => {
    const { line } = pipelineOf("spec-upkeep");
    const forward = line.edges
      .filter((edge) => edge.on === "success" && edge.from !== "fix-ci")
      .map((edge) => `${edge.from}>${edge.to}`);

    expect(line.entry).toBe("detect-drift");
    expect(forward).toEqual([
      "detect-drift>detect-unlinked",
      "detect-unlinked>update-specs",
      "update-specs>open-pr",
      "open-pr>await-ci",
      "await-ci>request-review",
      "request-review>done",
    ]);
  });

  it("ends a spec-upkeep run at done, before any agent, when the detectors found nothing, and after one when it left no commit", () => {
    const nothing = pipelineOf("spec-upkeep").line.edges.filter(
      (edge) => edge.on === "nothing",
    );

    expect(nothing).toEqual([
      { from: "detect-unlinked", to: "done", on: "nothing" },
      { from: "open-pr", to: "done", on: "nothing" },
    ]);
  });

  it("keys a spec-upkeep run on its day, and hands the agent the two briefs as drift.md and unlinked.md with write access to the branch", () => {
    const { line, stations } = pipelineOf("spec-upkeep");

    expect(subjectsOf(line)).toEqual(["upkeep"]);
    expect(stations["spec-upkeep-update-specs"].needs).toEqual([
      { name: "target", kind: "git", path: "target", access: "write" },
      { name: "drift", kind: "file", path: "drift.md" },
      { name: "unlinked", kind: "file", path: "unlinked.md" },
    ]);
  });

  it("sends a red spec-upkeep build to fix-ci twice at most, retries every failed station once and sends no failed outcome to the exit", () => {
    const { line } = pipelineOf("spec-upkeep");
    const failed = line.edges
      .filter((edge) => edge.on === "failed")
      .map((edge) => `${edge.from}>${edge.to}:${edge.iteration_max}`);

    expect(failed).toEqual([
      "detect-drift>detect-drift:1",
      "detect-unlinked>detect-unlinked:1",
      "update-specs>update-specs:1",
      "open-pr>open-pr:1",
      "await-ci>fix-ci:2",
      "fix-ci>fix-ci:1",
      "request-review>request-review:1",
    ]);
  });

  it("tells the upkeep agent to change specification files only, to commit drift and links separately, and where its briefs and its description are", () => {
    const { prompt } =
      pipelineOf("spec-upkeep").agent_definitions!["spec-upkeep-update-specs"]
        .settings;
    const told = [
      "NEVER change code, tests, build files or workflows",
      "spec: update statements that drifted from the code",
      "spec: link statements to the tests that validate them",
      "{drift_path}",
      "{unlinked_path}",
      "{pr_body_path}",
    ].filter((phrase) => prompt.includes(phrase));

    expect(told).toHaveLength(6);
  });

  it("tells the upkeep repair it cannot run tests, typechecks or builds, to read CI's verdict, and to leave a failure that is not a spec's alone", () => {
    const { prompt } =
      pipelineOf("spec-upkeep").agent_definitions!["spec-upkeep-fix-ci"]
        .settings;
    const told = [
      "YOU CANNOT RUN TESTS, TYPECHECKS OR BUILDS HERE",
      "/workspace/round-brief.md",
      "NEVER change code, tests, build files or workflows",
    ].filter((phrase) => prompt.includes(phrase));

    expect(told).toHaveLength(3);
    expect(prompt).not.toMatch(
      /npm run (test|build)|vitest|run only that step/,
    );
  });

  it("lets neither upkeep agent run tests, installs or builds", () => {
    const policies = ["spec-upkeep-update-specs", "spec-upkeep-fix-ci"].map(
      (agent) =>
        pipelineOf("spec-upkeep").agent_definitions![agent].settings.config.env
          .LORE_TEST_POLICY,
    );

    expect(policies).toEqual(["none", "none"]);
  });

  it("walks onboard from enrol through author, open-pr, await-ci and request-review to done, and an up-to-date repository through start-ingest to done", () => {
    const { line } = pipelineOf("onboard");
    const forward = line.edges
      .filter((edge) => edge.on === "success" && edge.from !== "fix-ci")
      .map((edge) => `${edge.from}>${edge.to}`);

    expect(line.entry).toBe("enrol");
    expect(forward).toEqual([
      "enrol>author",
      "author>open-pr",
      "open-pr>await-ci",
      "start-ingest>done",
      "await-ci>request-review",
      "request-review>done",
    ]);
  });

  it("sends a red onboard build to fix-ci twice at most and every fix-ci verdict back to the await-ci wait", () => {
    const { line } = pipelineOf("onboard");

    expect(
      edgesOn(line, "await-ci").filter((edge) => edge.to === "fix-ci"),
    ).toEqual([
      {
        from: "await-ci",
        to: "fix-ci",
        on: "changes_requested",
        iteration_max: 2,
      },
      { from: "await-ci", to: "fix-ci", on: "failed", iteration_max: 2 },
    ]);
    expect(
      edgesOn(line, "fix-ci").filter((edge) => edge.to === "await-ci"),
    ).toEqual([
      { from: "fix-ci", to: "await-ci", on: "success" },
      { from: "fix-ci", to: "await-ci", on: "changes_requested" },
    ]);
  });

  it("sends an onboard run to start-ingest and then done when open-pr found nothing on the branch to open a pull request from", () => {
    const { line } = pipelineOf("onboard");

    expect(
      edgesOn(line, "open-pr").find((edge) => edge.on === "changes_requested"),
    ).toEqual({
      from: "open-pr",
      to: "start-ingest",
      on: "changes_requested",
    });
    expect(edgesOn(line, "start-ingest")).toEqual([
      { from: "start-ingest", to: "done", on: "success" },
      {
        from: "start-ingest",
        to: "start-ingest",
        on: "failed",
        iteration_max: 1,
      },
    ]);
  });

  it("sends no failed outcome of onboard to the exit, and retries every failed station once", () => {
    const { line } = pipelineOf("onboard");
    const failed = line.edges.filter(
      (edge) => edge.on === "failed" && edge.from !== "await-ci",
    );

    expect(
      failed.map((edge) => `${edge.from}>${edge.to}:${edge.iteration_max}`),
    ).toEqual([
      "enrol>enrol:1",
      "author>author:1",
      "open-pr>open-pr:1",
      "start-ingest>start-ingest:1",
      "fix-ci>fix-ci:1",
      "request-review>request-review:1",
    ]);
  });

  it("keys an onboard run on task_id and makes await-ci a human station producing the three CI feedback values fix-ci needs", () => {
    const { line, stations } = pipelineOf("onboard");
    const produced = stations["onboard-await-ci"].produces.map(
      (value) => value.name,
    );
    const needed = stations["onboard-fix-ci"].needs
      .filter((need) => need.kind === "value")
      .map((need) => need.name);

    expect(subjectsOf(line)).toEqual(["task_id"]);
    expect(stations["onboard-await-ci"].kind).toBe("human");
    expect(needed).toEqual(produced);
  });

  it("hands both onboard agents the ticket as ticket.md and the branch with write access, and tells them its path", () => {
    const { stations, agent_definitions: agents } = pipelineOf("onboard");
    const agentNeeds = ["onboard-author", "onboard-fix-ci"].map((station) =>
      stations[station].needs.filter((need) => need.kind !== "value"),
    );
    const prompts = ["onboard-author", "onboard-fix-ci"].map(
      (agent) => agents![agent].settings.prompt,
    );

    expect(agentNeeds).toEqual([ONBOARD_AGENT_NEEDS, ONBOARD_AGENT_NEEDS]);
    expect(prompts.every((prompt) => prompt.includes("{ticket_path}"))).toBe(
      true,
    );
  });

  it("hands fix-ci the sha, the failed checks and what they printed in its prompt", () => {
    const { prompt } =
      pipelineOf("onboard").agent_definitions!["onboard-fix-ci"].settings;

    expect(prompt).toContain("## CI reported failures on {ci_feedback_sha}");
    expect(prompt).toContain("These checks failed: {ci_failed_checks}");
    expect(prompt).toContain("{ci_failure_summary}");
  });

  it("walks daily-digest from collect through refine to post, reaching post on every outcome of refine", () => {
    const { line } = pipelineOf("daily-digest");

    expect(line.nodes).toEqual([
      { id: "collect", station: "digest-collect" },
      { id: "refine", station: "digest-refine" },
      { id: "post", station: "digest-post" },
      { id: "done" },
    ]);
    expect(edgesOn(line, "refine")).toEqual([
      { from: "refine", to: "post", on: "always" },
    ]);
  });

  it("retries a failed digest collect or post once, so a second failure settles the run as iteration_max and not as success", () => {
    const { line } = pipelineOf("daily-digest");
    const failed = ["collect", "post"].map((node) =>
      edgesOn(line, node).find((edge) => edge.on === "failed"),
    );

    expect(failed).toEqual([
      { from: "collect", to: "collect", on: "failed", iteration_max: 1 },
      { from: "post", to: "post", on: "failed", iteration_max: 1 },
    ]);
  });

  it("keys a daily-digest run on digest_key, hands the agent the draft as digest-draft.md and takes digest.md back as an optional need of digest-post", () => {
    const { line, stations } = pipelineOf("daily-digest");
    const refine = stations["digest-refine"];
    const post = stations["digest-post"];

    expect({
      subject: line.args.digest_key,
      draft: refine.needs[0],
      message: refine.produces,
      messageNeed: post.needs.find((need) => need.name === "digest_message"),
    }).toMatchObject({
      subject: { kind: "value", subject: true },
      draft: { name: "digest_draft", kind: "file", path: "digest-draft.md" },
      message: [{ name: "digest_message", kind: "file", path: "digest.md" }],
      messageNeed: { name: "digest_message", kind: "file", optional: true },
    });
  });

  it("tells the digest agent the draft's and the message's paths, and names no repository clone", () => {
    const prompt =
      pipelineOf("daily-digest").agent_definitions?.["digest-refine"].settings
        .prompt ?? "";

    expect(prompt).toContain("{digest_draft_path}");
    expect(prompt).toContain("{digest_message_path}");
    expect(prompt).not.toContain("clone");
  });

  it("walks weekly-changelog from collect through intro to store, reaching store on every outcome of intro and straight from an empty collect", () => {
    const { line } = pipelineOf("weekly-changelog");

    expect({
      nodes: line.nodes,
      collect: edgesOn(line, "collect"),
      intro: edgesOn(line, "intro"),
    }).toEqual({
      nodes: [
        { id: "collect", station: "changelog-collect" },
        { id: "intro", station: "changelog-intro" },
        { id: "store", station: "changelog-store" },
        { id: "done" },
      ],
      collect: [
        { from: "collect", to: "intro", on: "success" },
        { from: "collect", to: "store", on: "empty" },
        { from: "collect", to: "collect", on: "failed", iteration_max: 1 },
      ],
      intro: [{ from: "intro", to: "store", on: "always" }],
    });
  });

  it("keys a weekly-changelog run on changelog_key, hands the agent the week as changelog-week.json and takes intro.md back as an optional need of changelog-store", () => {
    const { line, stations } = pipelineOf("weekly-changelog");

    expect({
      subject: line.args.changelog_key,
      week: stations["changelog-intro"].needs[0],
      intro: stations["changelog-intro"].produces,
      introNeed: stations["changelog-store"].needs.find(
        (need) => need.name === "changelog_intro",
      ),
    }).toMatchObject({
      subject: { kind: "value", subject: true },
      week: {
        name: "changelog_week",
        kind: "file",
        path: "changelog-week.json",
      },
      intro: [{ name: "changelog_intro", kind: "file", path: "intro.md" }],
      introNeed: { name: "changelog_intro", kind: "file", optional: true },
    });
  });

  it("tells the changelog agent the week's and the intro's paths, and names no repository clone", () => {
    const prompt =
      pipelineOf("weekly-changelog").agent_definitions?.["changelog-intro"]
        .settings.prompt ?? "";

    expect({
      week: prompt.includes("{changelog_week_path}"),
      intro: prompt.includes("{changelog_intro_path}"),
      clone: prompt.includes("clone"),
    }).toEqual({ week: true, intro: true, clone: false });
  });

  it("hands the diagnosis from diagnose to verify and decompose as diagnosis.md, a file rather than a value the agent may leave out", () => {
    const { stations } = pipelineOf("issue-triage");
    const produced = stations["triage-diagnose"]?.produces.find(
      (produce) => produce.name === "diagnosis",
    );
    const asFile = { name: "diagnosis", kind: "file", path: "diagnosis.md" };

    expect({
      produced,
      verify: needOf(stations["triage-verify"], "diagnosis"),
      decompose: needOf(stations["triage-decompose"], "diagnosis"),
    }).toMatchObject({ produced: asFile, verify: asFile, decompose: asFile });
  });

  it("walks merge from settle through close-issue, outcome-stats, curate, memory-feedback and trust to done", () => {
    const { line } = pipelineOf("merge");

    expect(line.nodes).toEqual([
      { id: "settle", station: "merge-settle" },
      { id: "close-issue", station: "merge-close-issue" },
      { id: "outcome-stats", station: "merge-outcome-stats" },
      { id: "curate", station: "merge-curate" },
      { id: "memory-feedback", station: "merge-memory-feedback" },
      { id: "trust", station: "merge-trust" },
      { id: "done" },
    ]);
  });

  it("walks merge on from every step after settle whatever its outcome, and retries a failed settle once so a second failure settles the run as iteration_max", () => {
    const { line } = pipelineOf("merge");

    expect(line.edges).toEqual([
      { from: "settle", to: "close-issue", on: "success" },
      { from: "settle", to: "settle", on: "failed", iteration_max: 1 },
      { from: "close-issue", to: "outcome-stats", on: "always" },
      { from: "outcome-stats", to: "curate", on: "always" },
      { from: "curate", to: "memory-feedback", on: "always" },
      { from: "memory-feedback", to: "trust", on: "always" },
      { from: "trust", to: "done", on: "always" },
    ]);
  });

  it("walks auto-merge from await-merge straight to approve, with no fix station in the line", () => {
    const { line, stations } = pipelineOf("auto-merge");

    expect({
      edges: line.edges.filter((edge) => edge.from === "await-merge"),
      stations: Object.keys(stations),
    }).toEqual({
      edges: [
        { from: "await-merge", to: "approve", on: "success" },
        { from: "await-merge", to: "done", on: "failed" },
      ],
      stations: ["auto-merge-await", "auto-merge-approve"],
    });
  });

  it("keys an auto-merge run on merge_pr_url and defines no agent", () => {
    const { line, agent_definitions: agents } = pipelineOf("auto-merge");

    expect({ subject: line.args.merge_pr_url, agents }).toEqual({
      subject: { kind: "value", subject: true },
      agents: undefined,
    });
  });

  it("keys a merge run on its task_id and hands every merge station that one value", () => {
    const { line, stations } = pipelineOf("merge");

    expect(line.args).toEqual({
      started_by: { kind: "value" },
      task_id: { kind: "value", subject: true },
    });
    expect(Object.values(stations)).toMatchObject(
      Array.from({ length: 6 }, () => ({
        kind: "service",
        outcomes: ["success", "failed"],
        needs: [{ name: "task_id", kind: "value" }],
        produces: [],
      })),
    );
  });

  it("routes both formal reviews through the story, the implementation check and the issue check before posting the verdict", () => {
    const route = [
      "prepare",
      "tell-story",
      "publish-story",
      "check-implementation",
      "check-issue",
      "publish-checks",
      "finalize",
      "post-review",
      "done",
    ];
    const reads = [
      ["test_evidence"],
      ["story", "code_evidence", "test_evidence"],
      [
        "story",
        "implementation_check",
        "issue_evidence",
        "code_evidence",
        "test_evidence",
      ],
    ];

    for (const name of ["code-review", "code-review-recheck"]) {
      const { line, stations } = pipelineOf(name);
      const agents = line.nodes
        .filter((node) => route.includes(node.id))
        .map((node) => stations[node.station ?? ""])
        .filter((station) => station?.kind === "agent");
      const targets = (nodes: string[], outcome: string) =>
        nodes.map(
          (node) => edgesOn(line, node).find((edge) => edge.on === outcome)?.to,
        );

      expect({
        success: targets(route.slice(0, -1), "success"),
        failure: targets(route.slice(0, -2), "failed"),
        incomplete: edgesOn(line, "publish-incomplete"),
        passes: agents.map((agent) => [
          agent.conversation,
          agent.agent_definition,
          agent.needs.map((need) => need.name),
        ]),
      }).toEqual({
        success: route.slice(1),
        failure: route.slice(0, -2).map(() => "publish-incomplete"),
        incomplete: [
          { from: "publish-incomplete", on: "always", to: "review-whole" },
        ],
        passes: [
          ["new", "review-story", reads[0]],
          ["new", "review-implementation", reads[1]],
          ["new", "review-issue", reads[2]],
        ],
      });
    }
  });

  it.each(["code-review", "code-review-recheck"])(
    "sends a %s run to the documents check after both checks when the pull request changes documents, straight to it for documents alone, and straight to finalize for links alone",
    (name) => {
      const { line, stations } = pipelineOf(name);
      const docs = stations["review-docs"];

      expect({
        routes: ["prepare", "publish-checks", "check-docs"]
          .flatMap((node) => edgesOn(line, node))
          .filter((edge) => !["tell-story", "review-whole"].includes(edge.to))
          .map((edge) => [edge.from, edge.on, edge.to]),
        gate: line.nodes.find((node) => node.id === "publish-checks")?.station,
        checkout: line.nodes.find((node) => node.id === "check-docs"),
        agent: [docs.agent_definition, docs.conversation],
        reads: docs.needs.map((need) => [need.name, need.path]),
        answer: docs.produces,
      }).toMatchObject({
        routes: [
          ["prepare", "failed", "publish-incomplete"],
          ["prepare", "superseded", "done"],
          ["prepare", "docs_only", "check-docs"],
          ["prepare", "links_only", "finalize"],
          ["publish-checks", "success", "finalize"],
          ["publish-checks", "docs", "check-docs"],
          ["publish-checks", "failed", "publish-incomplete"],
          ["check-docs", "success", "finalize"],
          ["check-docs", "failed", "publish-incomplete"],
        ],
        gate: "code-review-docs-gate",
        checkout: {
          id: "check-docs",
          station: "review-docs",
          bind: { target: "repo" },
        },
        agent: ["review-docs", "new"],
        reads: [
          ["docs_evidence", "docs.json"],
          ["target", "target"],
        ],
        answer: [{ name: "docs_check", kind: "file", from: "output" }],
      });
    },
  );

  it("tells review-docs to judge a statement by what its linked tests assert, to check the rest against the checkout, and never to block on a missing link", () => {
    const prompt = promptOnOneLine("review-docs");

    expect(
      [
        "judge by the assertions, never by a test's title, a name or a comment",
        "`contradiction`: a linked test asserts something else than the statement says, or its file is missing",
        "`missing_test`: the linked tests assert nothing about what the statement says, or prove only a part of it",
        "`unlinked`. It asks for a link and never for more",
        "Check it against /workspace/target: search for the name, open the file, and report only what you looked up",
        "The `location` of a gap is the `path` and `line` of its statement",
        "Never write that a file could not be opened or checked unless a command you ran on it failed",
        "only a person's answer counts",
      ].filter((rule) => !prompt.includes(rule)),
    ).toEqual([]);
  });

  it.each([
    ["code-review", "code-review"],
    ["code-review-recheck", "code-review-recheck"],
  ])(
    "sends a %s run whose change the collector cannot split, or whose pass or post failed, to the %s agent, which reads the whole diff on gemini-4-argon and hands its verdict to post-review",
    (name, agent) => {
      const pipeline = pipelineOf(name);
      const { line } = pipeline;

      expect(
        ["prepare", "publish-incomplete", "review-whole", "post-review"]
          .flatMap((node) => edgesOn(line, node))
          .map((edge) => [edge.from, edge.on, edge.to]),
      ).toEqual([
        ["prepare", "success", "tell-story"],
        ["prepare", "failed", "publish-incomplete"],
        ["prepare", "whole_diff", "review-whole"],
        ["prepare", "superseded", "done"],
        ["prepare", "docs_only", "check-docs"],
        ["prepare", "links_only", "finalize"],
        ["publish-incomplete", "always", "review-whole"],
        ["review-whole", "success", "post-review"],
        ["review-whole", "changes_requested", "post-review"],
        ["review-whole", "failed", "review-whole"],
        ["post-review", "superseded", "done"],
        ["post-review", "success", "done"],
        ["post-review", "failed", "review-whole"],
      ]);
      expect(pipeline).toMatchObject({
        line: {
          nodes: expect.arrayContaining([
            { id: "review-whole", station: agent, bind: { target: "repo" } },
          ]),
        },
        stations: {
          "prepare-code-review": {
            outcomes: [
              "success",
              "docs_only",
              "links_only",
              "whole_diff",
              "superseded",
              "failed",
            ],
            produces: expect.arrayContaining([
              expect.objectContaining({
                name: "whole_diff_reason",
                kind: "value",
              }),
            ]),
          },
          [agent]: {
            agent_definition: agent,
            needs: expect.arrayContaining([
              { name: "target", kind: "git", path: "target", access: "read" },
            ]),
            produces: [{ name: "review_output", kind: "file", from: "output" }],
          },
        },
        agent_definitions: {
          [agent]: { settings: { model: "gemini-4-argon" } },
        },
      });
    },
  );

  it("runs the implementation loop on claude-sonnet-5-5 for tdd-round, claude-opus-5-5 for test-review, gemini-4-carbon for fix-ci and sync and gemini-4-hydrogen for dod, the story review on gemini-4-argon and gemini-4-hydrogen and the reply on gemini-4-hydrogen", () => {
    const loop = pipelineOf("implementation-loop").agent_definitions ?? {};
    const wholeDiffReviewers = ["code-review", "code-review-recheck"];
    const modelsOf = (ids: string[]): string[] =>
      ids.flatMap((id) =>
        Object.entries(pipelineOf(id).agent_definitions ?? {})
          .filter(([name]) => !wholeDiffReviewers.includes(name))
          .map(([, definition]) => definition.settings.model),
      );

    expect({
      tddRound: loop["loop-tdd-round"]?.settings.model,
      testReview: loop["loop-test-review"]?.settings.model,
      fixCi: loop["loop-fix-ci"]?.settings.model,
      restOfLoop: [
        ...new Set(
          Object.entries(loop)
            .filter(
              ([name]) =>
                !["loop-tdd-round", "loop-test-review", "loop-fix-ci"].includes(
                  name,
                ),
            )
            .map(([, definition]) => definition.settings.model),
        ),
      ],
      reviewers: [...new Set(modelsOf(["code-review", "code-review-recheck"]))],
      reply: modelsOf(["code-review-reply"]),
    }).toEqual({
      tddRound: "claude-sonnet-5-5",
      testReview: "claude-opus-5-5",
      fixCi: "gemini-4-carbon",
      restOfLoop: ["gemini-4-carbon", "gemini-4-hydrogen"],
      reviewers: ["gemini-4-argon", "gemini-4-hydrogen"],
      reply: ["gemini-4-hydrogen"],
    });
  });

  it("keys code-review on pr_url, code-review-recheck on head_sha and code-review-reply on review_id, so a re-check never joins an open review, two re-checks of one sha are one run, and one review is answered once", () => {
    const subjectArgs = (id: string): string[] =>
      Object.entries(pipelineOf(id).line.args)
        .filter(([, arg]) => arg.subject)
        .map(([name]) => name);

    expect({
      review: subjectArgs("code-review"),
      recheck: subjectArgs("code-review-recheck"),
      reply: subjectArgs("code-review-reply"),
    }).toEqual({
      review: ["pr_url"],
      recheck: ["head_sha"],
      reply: ["review_id"],
    });
  });

  it("enters code-review-reply at read-review and clones the repository with write access for its code-review-refine station", () => {
    const { line, stations } = pipelineOf("code-review-reply");

    expect({
      entry: line.entry,
      target: needOf(stations["code-review-refine"], "target"),
    }).toMatchObject({
      entry: "read-review",
      target: { kind: "git", access: "write" },
    });
  });

  it("starts code-review-reply from the repository, the pull request and the review alone, and gives post-reply the review id so each answer lands under a comment of that review", () => {
    const { line, stations } = pipelineOf("code-review-reply");

    expect({
      args: Object.keys(line.args),
      readReview: stations["read-review"]?.needs.map((need) => need.name),
      postReply: stations["post-reply"]?.needs.map((need) => need.name),
    }).toEqual({
      args: ["started_by", "repo", "pr_url", "review_id"],
      readReview: ["pr_url", "review_id"],
      postReply: ["reply_output", "pr_url", "review_id"],
    });
  });

  it("tells the reply agent to answer each line comment by its id, shows both reply blocks whole, and promises it no intent and no thread it was not given", () => {
    const prompt = promptOnOneLine("code-review-refine");

    expect({
      answersById: prompt.includes("`inline comment <id> on <path>`"),
      replyBlock: prompt.includes("```REVIEW_REPLY"),
      threadBlock: [
        "```REVIEW_THREAD_REPLIES",
        '"comment_id"',
        '"reply"',
        '"resolved"',
      ].every((part) => prompt.includes(part)),
      namesAnIntent: /intent/i.test(prompt),
      postsItself: prompt.includes("post one clarifying question"),
    }).toEqual({
      answersById: true,
      replyBlock: true,
      threadBlock: true,
      namesAnIntent: false,
      postsItself: false,
    });
  });

  it("gives the reply agent the optional issue file and keeps it out of the five review passes", () => {
    const stations = [
      pipelineOf("code-review-reply").stations["code-review-refine"],
    ];

    expect(stations.map((station) => needOf(station, "issue"))).toEqual(
      stations.map(() => ({
        name: "issue",
        kind: "file",
        path: "issue.md",
        optional: true,
      })),
    );
  });

  it("takes head_sha as an optional need on post-review", () => {
    expect(
      needOf(pipelineOf("code-review").stations["post-review"], "head_sha"),
    ).toEqual({ name: "head_sha", kind: "value", optional: true });
  });

  it("pins the enums of merge_state, review_mode, docs_changed, issue_coverage and release_bump_kind to service stations only", () => {
    const enums = [...PIPELINES.values()].flatMap(({ line, stations }) =>
      Object.entries(stations).flatMap(([name, station]) =>
        station.produces
          .filter((made) => made.enum !== undefined)
          .map((made) => [
            `${line.id} / ${name} / ${made.name}`,
            station.kind,
            made.enum,
          ]),
      ),
    );

    expect(enums.sort()).toEqual([
      [
        "auto-merge / auto-merge-approve / merge_state",
        "service",
        ["armed", "merged"],
      ],
      [
        "code-review / prepare-code-review / docs_changed",
        "service",
        ["true", "false"],
      ],
      [
        "code-review / prepare-code-review / review_mode",
        "service",
        ["docs", "story", "links"],
      ],
      [
        "code-review-recheck / prepare-code-review / docs_changed",
        "service",
        ["true", "false"],
      ],
      [
        "code-review-recheck / prepare-code-review / review_mode",
        "service",
        ["docs", "story", "links"],
      ],
      [
        "implementation-loop / loop-ready-for-review / issue_coverage",
        "service",
        ["full", "partial"],
      ],
      [
        "release / release-tag / release_bump_kind",
        "service",
        ["major", "minor", "patch"],
      ],
    ]);
  });

  it("starts lore-run-settled on internal.run.settled", () => {
    expect(pipelineOf("lore-run-settled").line.start?.on).toEqual([
      "internal.run.settled",
    ]);
  });
});

describe("the planning pipelines", () => {
  it("runs the sketch agent on the default branch, fresh on every visit, with refine optional", () => {
    const { line, stations } = pipelineOf("plan-prototype");
    const node = line.nodes.find((each) => each.id === "sketch");
    const station = stations["plan-sketch"];

    expect({
      station: node?.station,
      bind: node?.bind,
      passEnd: line.nodes.find((each) => each.id === "sketch-pass-end")
        ?.station,
      conversation: station?.conversation,
      refine: needOf(station, "refine"),
      description: needOf(station, "description"),
    }).toEqual({
      station: "plan-sketch",
      bind: { target: "base" },
      passEnd: "plan-pass-end",
      conversation: undefined,
      refine: { name: "refine", kind: "value", optional: true },
      description: undefined,
    });
  });

  it("ends the run failed when split-sections, assemble, qa-questions, qa-gate, spec-findings, open-spec-pr or plan-handback fails, and done when the spec PR closes", () => {
    const { line } = pipelineOf("plan-approve");
    const settledBy = (to: string) =>
      line.edges
        .filter((edge) => edge.to === to && edge.on !== "success")
        .map((edge) => `${edge.from}:${edge.on}`)
        .sort();

    expect({ failed: settledBy("failed"), done: settledBy("done") }).toEqual({
      failed: [
        "assemble:failed",
        "open-spec-pr:failed",
        "plan-handback:failed",
        "qa-gate:failed",
        "qa-questions:failed",
        "spec-findings:failed",
        "split-sections:failed",
      ],
      done: ["merged:failed"],
    });
  });

  it("retries every failed planning agent but the write branches once before the run fails, and no service station", () => {
    const { line } = pipelineOf("plan-approve");
    const retried = line.edges
      .filter((edge) => edge.on === "failed" && edge.from === edge.to)
      .map((edge) => `${edge.from}:${edge.iteration_max}`)
      .sort();

    expect(retried).toEqual([
      "analyse-specs:1",
      "draft:1",
      "qa-answer:1",
      "qa-generate:1",
      "qa-recheck:1",
      "rework:1",
    ]);
  });

  it("freezes the questions first, then drafts the spec from the intent, lists the sections, fans a write pod out over them and joins them at assemble", () => {
    const { line } = pipelineOf("plan-approve");
    const success = (node: string) =>
      edgesOn(line, node).find((edge) => edge.on === "success");

    expect({
      fromAnalysis: success("analyse-specs"),
      fromQuestions: success("qa-questions"),
      fromDraft: success("draft"),
      fromSplit: edgesOn(line, "split-sections"),
      fromWrite: edgesOn(line, "write"),
      fromAssemble: edgesOn(line, "assemble"),
    }).toEqual({
      fromAnalysis: { from: "analyse-specs", to: "qa-generate", on: "success" },
      fromQuestions: { from: "qa-questions", to: "draft", on: "success" },
      fromDraft: { from: "draft", to: "split-sections", on: "success" },
      fromSplit: [
        { from: "split-sections", to: "write", on: "success" },
        { from: "split-sections", to: "failed", on: "failed" },
      ],
      fromWrite: [
        { from: "write", to: "assemble", on: "success" },
        { from: "write", to: "assemble", on: "failed" },
      ],
      fromAssemble: [
        {
          from: "assemble",
          to: "split-sections",
          on: "retry",
          iteration_max: 5,
        },
        { from: "assemble", to: "qa-answer", on: "success" },
        { from: "assemble", to: "failed", on: "failed" },
      ],
    });
  });

  it("freezes the plan's questions once, checks them against the plan, answers them blind, and sends only the failing sections back through split-sections at most SPEC_QA_ROUNDS times before open-spec-pr", () => {
    const { line } = pipelineOf("plan-approve");

    expect(
      [
        "qa-generate",
        "qa-questions",
        "qa-answer",
        "qa-recheck",
        "qa-gate",
      ].flatMap((node) => edgesOn(line, node)),
    ).toEqual([
      { from: "qa-generate", to: "qa-questions", on: "success" },
      {
        from: "qa-generate",
        to: "qa-generate",
        on: "failed",
        iteration_max: 1,
      },
      { from: "qa-questions", to: "draft", on: "success" },
      {
        from: "qa-questions",
        to: "qa-generate",
        on: "changes_requested",
        iteration_max: 2,
      },
      { from: "qa-questions", to: "failed", on: "failed" },
      { from: "qa-answer", to: "qa-gate", on: "success" },
      { from: "qa-answer", to: "qa-answer", on: "failed", iteration_max: 1 },
      {
        from: "qa-recheck",
        to: "qa-gate",
        on: "success",
        iteration_max: SPEC_QA_ROUNDS,
      },
      { from: "qa-recheck", to: "qa-recheck", on: "failed", iteration_max: 1 },
      { from: "qa-gate", to: "open-spec-pr", on: "success" },
      { from: "qa-gate", to: "spec-findings", on: "stalled" },
      {
        from: "qa-gate",
        to: "qa-recheck",
        on: "recheck",
        iteration_max: SPEC_QA_ROUNDS,
      },
      {
        from: "qa-gate",
        to: "split-sections",
        on: "changes_requested",
        iteration_max: SPEC_QA_ROUNDS,
      },
      { from: "qa-gate", to: "failed", on: "failed" },
    ]);
  });

  it("gives qa-gate the spec branch, the spec plan, the citable blocks, the frozen questions, the answers, a second pod's answers and its own history, and has it produce the briefs the writer and the pull request read", () => {
    const gate = pipelineOf("plan-approve").stations["qa-gate"];

    expect({
      needs: gate.needs.map((need) => need.name),
      produces: gate.produces.map((produced) => produced.name),
      target: needOf(gate, "target"),
    }).toEqual({
      needs: [
        "target",
        "spec_plan",
        "plan_blocks",
        "qa_questions",
        "qa_answers",
        "qa_recheck_answers",
        "qa_history",
      ],
      produces: [
        "qa_failures",
        "qa_advisory",
        "qa_history",
        "redo_sections",
        "qa_recheck_blind",
        "qa_verdict",
        "plan_coverage",
      ],
      target: { name: "target", kind: "git", path: "target", access: "read" },
    });
  });

  it("has spec-analysis produce repo-context.md, and hands it to draft and write as an optional file", () => {
    const { stations } = pipelineOf("plan-approve");
    const context = {
      name: "repo_context",
      kind: "file",
      path: "repo-context.md",
      optional: true,
    };

    expect({
      produced: stations["spec-analysis"].produces.map((out) => out.name),
      draft: needOf(stations["spec-draft"], "repo_context"),
      write: needOf(stations["spec-write"], "repo_context"),
    }).toEqual({
      produced: ["spec_plan", "repo_context"],
      draft: context,
      write: context,
    });
  });

  it("fans split-sections out over its sections list to write, and sends a retry and a failing gate back through it on separate counters", () => {
    const { line } = pipelineOf("plan-approve");
    const intoSplit = line.edges
      .filter((edge) => edge.to === "split-sections")
      .map((edge) => `${edge.from}:${edge.on}:${edge.iteration_max ?? "-"}`);

    expect({
      fanout: line.nodes.find((node) => node.id === "split-sections")?.fanout,
      body: line.nodes.find((node) => node.id === "write")?.station,
      intoSplit,
    }).toEqual({
      fanout: { over: "sections", to: "write" },
      body: "spec-write",
      intoSplit: [
        "draft:success:-",
        "assemble:retry:5",
        "qa-gate:changes_requested:5",
      ],
    });
  });

  it("has write read the target without writing it, take its section as the item, and produce a section patch the assemble join collects", () => {
    const { stations } = pipelineOf("plan-approve");
    const assemble = stations.assemble;

    expect({
      target: needOf(stations["spec-write"], "target"),
      item: needOf(stations["spec-write"], "item"),
      produces: stations["spec-write"].produces,
      collects: needOf(assemble, "section_patches"),
      assembleOutcomes: assemble.outcomes,
    }).toMatchObject({
      target: { name: "target", kind: "git", path: "target", access: "read" },
      item: { name: "item", kind: "value" },
      produces: [
        { name: "section_patch", kind: "file", path: "section-patch.json" },
      ],
      collects: {
        name: "section_patches",
        kind: "value",
        collect: "section_patch",
      },
      assembleOutcomes: ["success", "retry", "failed"],
    });
  });

  it("has split-sections read the plan blocks, its state and the gate's redo request, and produce the sections value it fans out over and its state", () => {
    const split = pipelineOf("plan-approve").stations["split-sections"];

    expect({
      outcomes: split.outcomes,
      needs: split.needs.map((need) => need.name),
      produces: split.produces.map((out) => [out.name, out.kind]),
    }).toEqual({
      outcomes: ["success", "failed"],
      needs: ["plan_blocks", "section_state", "redo_sections"],
      produces: [
        ["sections", "value"],
        ["section_state", "file"],
      ],
    });
  });

  it("has qa-recheck answer only the questions the gate failed, for a second opinion, and hand them back through qa_recheck_answers", () => {
    const { stations } = pipelineOf("plan-approve");
    const recheck = stations["spec-qa-recheck"];

    expect({
      agent: recheck.agent_definition,
      outcomes: recheck.outcomes,
      needs: recheck.needs.map((need) => [need.name, need.path]),
      produces: recheck.produces.map((out) => [out.name, out.path]),
      gateOutcomes: stations["qa-gate"].outcomes,
    }).toEqual({
      agent: "spec-qa-recheck",
      outcomes: ["success", "failed"],
      needs: [
        ["target", "target"],
        ["qa_recheck_blind", "qa-recheck-blind.json"],
      ],
      produces: [["qa_recheck_answers", "qa-recheck-answers.json"]],
      gateOutcomes: [
        "success",
        "stalled",
        "recheck",
        "changes_requested",
        "failed",
      ],
    });
  });

  it("hands open-spec-pr the checks that still fail and the advisory ones as optional files for its body", () => {
    const pr = pipelineOf("plan-approve").stations["open-spec-pr"];

    expect(
      ["qa_failures", "qa_advisory", "plan_coverage"].map((name) =>
        needOf(pr, name),
      ),
    ).toEqual(
      ["qa_failures", "qa_advisory", "plan_coverage"].map((name) => ({
        name,
        kind: "file",
        optional: true,
      })),
    );
  });

  it("hands spec-rework the citable plan blocks and the last coverage as optional files its prompt names", () => {
    const write = pipelineOf("plan-approve").stations["spec-rework"];
    const prompt = promptOnOneLine("spec-rework");

    expect({
      blocks: needOf(write, "plan_blocks"),
      coverage: needOf(write, "plan_coverage"),
      named: [
        prompt.includes("/workspace/plan-blocks.json"),
        prompt.includes("/workspace/plan-coverage.md"),
      ],
    }).toEqual({
      named: [true, true],
      blocks: {
        name: "plan_blocks",
        kind: "file",
        path: "plan-blocks.json",
        optional: true,
      },
      coverage: {
        name: "plan_coverage",
        kind: "file",
        path: "plan-coverage.md",
        optional: true,
      },
    });
  });

  it("walks plan-create, plan-refine, plan-validate, plan-prototype and plan-approve from their own entry to done or failed, each taking plan_id as its subject", () => {
    const lines: [string, string, string[]][] = [
      [
        "plan-create",
        "analyze",
        ["analyze", "done", "failed", "plan-grounding"],
      ],
      [
        "plan-refine",
        "analyze",
        ["analyze", "done", "failed", "plan-grounding", "plan-pass-end"],
      ],
      [
        "plan-validate",
        "validate",
        ["done", "failed", "plan-findings", "validate"],
      ],
      [
        "plan-prototype",
        "sketch",
        ["done", "failed", "sketch", "sketch-pass-end"],
      ],
      [
        "plan-approve",
        "analyse-specs",
        [
          "analyse-specs",
          "assemble",
          "done",
          "draft",
          "failed",
          "merged",
          "open-spec-pr",
          "plan-handback",
          "qa-answer",
          "qa-gate",
          "qa-generate",
          "qa-questions",
          "qa-recheck",
          "rework",
          "spec-findings",
          "split-sections",
          "write",
        ],
      ],
    ];
    const shapeOf = (id: string) => {
      const { line } = pipelineOf(id);

      return {
        entry: line.entry,
        exit: line.exit,
        fail: line.fail,
        nodeIds: line.nodes.map((node) => node.id).sort(),
        args: Object.keys(line.args).sort(),
        subjects: subjectsOf(line),
      };
    };

    expect(Object.fromEntries(lines.map(([id]) => [id, shapeOf(id)]))).toEqual(
      Object.fromEntries(
        lines.map(([id, entry, nodeIds]) => [
          id,
          {
            entry,
            exit: "done",
            fail: "failed",
            nodeIds,
            args:
              id === "plan-approve"
                ? ["base", "plan_id", "plan_md", "repo", "started_by"]
                : ["base", "plan_id", "repo", "started_by"],
            subjects: ["plan_id"],
          },
        ]),
      ),
    );
  });

  it("routes plan-create analyze to plan-grounding then done, plan-refine analyze through plan-pass-end and plan-grounding to done, plan-validate validate to plan-findings then done, and plan-prototype sketch to sketch-pass-end then done, with no step that waits on a person", () => {
    const routeOf = (id: string) => {
      const { line, stations } = pipelineOf(id);
      const kinds = line.nodes.flatMap((node) =>
        node.station ? [stations[node.station]?.kind] : [],
      );

      return {
        edges: line.edges
          .map((edge) => `${edge.from}:${edge.on}->${edge.to}`)
          .sort(),
        binds: Object.fromEntries(
          line.nodes.map((node) => [node.id, node.bind?.["target"] ?? null]),
        ),
        stationKinds: [...new Set(kinds)].sort(),
        humanSteps: kinds.filter((kind) => kind === "human"),
      };
    };
    const analyze = pipelineOf("plan-refine").stations["plan-analyze"];

    expect({
      create: routeOf("plan-create"),
      refine: routeOf("plan-refine"),
      validate: routeOf("plan-validate"),
      prototype: routeOf("plan-prototype"),
      refineConversation: {
        conversation: analyze?.conversation,
        conversationKey: analyze?.conversation_key,
      },
    }).toEqual({
      create: {
        edges: [
          "analyze:changes_requested->plan-grounding",
          "analyze:failed->failed",
          "analyze:success->plan-grounding",
          "plan-grounding:always->done",
        ],
        binds: {
          analyze: "repo",
          "plan-grounding": "base",
          done: null,
          failed: null,
        },
        stationKinds: ["agent", "service"],
        humanSteps: [],
      },
      refine: {
        edges: [
          "analyze:changes_requested->plan-pass-end",
          "analyze:failed->plan-pass-end",
          "analyze:success->plan-pass-end",
          "plan-grounding:always->done",
          "plan-pass-end:failed->failed",
          "plan-pass-end:success->plan-grounding",
        ],
        binds: {
          analyze: "repo",
          "plan-pass-end": null,
          "plan-grounding": "base",
          done: null,
          failed: null,
        },
        stationKinds: ["agent", "service"],
        humanSteps: [],
      },
      validate: {
        edges: [
          "plan-findings:failed->failed",
          "plan-findings:success->done",
          "validate:always->plan-findings",
        ],
        binds: {
          validate: "base",
          "plan-findings": null,
          done: null,
          failed: null,
        },
        stationKinds: ["agent", "service"],
        humanSteps: [],
      },
      prototype: {
        edges: [
          "sketch-pass-end:failed->failed",
          "sketch-pass-end:success->done",
          "sketch:always->sketch-pass-end",
        ],
        binds: {
          sketch: "base",
          "sketch-pass-end": null,
          done: null,
          failed: null,
        },
        stationKinds: ["agent", "service"],
        humanSteps: [],
      },
      refineConversation: {
        conversation: "continue",
        conversationKey: "plan_id",
      },
    });
  });

  it("sends plan-approve's three hand-backs, analyse-specs changes_requested, spec-findings success and merged changes_requested, to plan-handback, a service station taking plan_id, which ends at done or failed, and takes the plan as the plan_md file", () => {
    const { line, stations } = pipelineOf("plan-approve");
    const handback = stations["plan-handback"];

    expect({
      handbackIn: line.edges
        .filter((edge) => edge.to === "plan-handback")
        .map((edge) => `${edge.from}:${edge.on}`)
        .sort(),
      handbackOut: line.edges
        .filter((edge) => edge.from === "plan-handback")
        .map((edge) => `${edge.on}->${edge.to}`)
        .sort(),
      station: {
        kind: handback?.kind,
        outcomes: handback?.outcomes,
        needs: handback?.needs.map(({ name, kind }) => ({ name, kind })),
      },
      planMd: line.args["plan_md"]?.kind,
      authorNodes: line.nodes.filter((node) => node.station === "author"),
      fanout: line.nodes.find((node) => node.id === "split-sections")?.fanout,
    }).toEqual({
      handbackIn: [
        "analyse-specs:changes_requested",
        "merged:changes_requested",
        "spec-findings:success",
      ],
      handbackOut: ["failed->failed", "success->done"],
      station: {
        kind: "service",
        outcomes: ["success", "failed"],
        needs: [{ name: "plan_id", kind: "value" }],
      },
      planMd: "file",
      authorNodes: [],
      fanout: { over: "sections", to: "write" },
    });
  });

  it("gives spec-rework git write access to target and tells it to push its own commit", () => {
    const { stations } = pipelineOf("plan-approve");

    expect({
      target: needOf(stations["spec-rework"], "target"),
      pushes: promptOnOneLine("spec-rework").includes(
        "git -C /workspace/target push origin HEAD",
      ),
    }).toEqual({
      target: { name: "target", kind: "git", path: "target", access: "write" },
      pushes: true,
    });
  });

  it("has validate read the default branch as it stands when the visit opens, not the spec branch cut when the run started", () => {
    const { line } = pipelineOf("plan-validate");

    expect(line.nodes.find((node) => node.id === "validate")?.bind).toEqual({
      target: "base",
    });
  });

  it("sends a gate that gave up to plan-handback through spec-findings, which writes the checks the spec could not uphold into the plan, and ends the run failed when that write fails", () => {
    const { line, stations } = pipelineOf("plan-approve");

    expect({
      fromFindings: edgesOn(line, "spec-findings"),
      station: line.nodes.find((node) => node.id === "spec-findings")?.station,
      findings: stations["spec-findings"],
    }).toMatchObject({
      fromFindings: [
        { from: "spec-findings", to: "plan-handback", on: "success" },
        { from: "spec-findings", to: "failed", on: "failed" },
      ],
      station: "spec-findings",
      findings: {
        kind: "service",
        outcomes: ["success", "failed"],
        needs: [
          { name: "plan_id", kind: "value" },
          { name: "qa_verdict", kind: "file" },
        ],
        produces: [],
      },
    });
  });

  it("has the validation read the live plan through lore_plan_read rather than a plan.md snapshot", () => {
    const { stations } = pipelineOf("plan-validate");

    expect({
      planId: needOf(stations["plan-validate"], "plan_id")?.kind,
      snapshot: needOf(stations["plan-validate"], "plan_md"),
      readsLive: promptOnOneLine("plan-validate").includes(
        "lore_plan_read {plan_id}",
      ),
    }).toEqual({ planId: "value", snapshot: undefined, readsLive: true });
  });

  it("tells every planning agent to pass repo on every lore call", () => {
    const agents = [
      "plan-analyze",
      "plan-sketch",
      "plan-validate",
      "spec-analysis",
      "spec-rework",
    ];

    expect(
      agents.map((agent) =>
        promptOnOneLine(agent).includes(
          "Pass `repo` (the owner/name your task names above) on every `lore_*` call",
        ),
      ),
    ).toEqual(agents.map(() => true));
  });

  it("runs the draft, question and answer agents on gemini-4-hydrogen at 1.5 and 7.5 dollars per million input and output tokens, cache reads at 0.15", () => {
    const agents = [
      "spec-draft",
      "spec-qa-generate",
      "spec-qa-answer",
      "spec-qa-recheck",
    ];
    const { agent_definitions } = pipelineOf("plan-approve");

    expect(
      agents.map((agent) => ({
        agent,
        model: agent_definitions?.[agent]?.settings.model,
        prices: agent_definitions?.[agent]?.settings.prices,
      })),
    ).toEqual(
      agents.map((agent) => ({
        agent,
        model: "gemini-4-hydrogen",
        prices: {
          "gemini-4-hydrogen": {
            input_per_million: 1.5,
            output_per_million: 7.5,
            cache_read_per_million: 0.15,
          },
        },
      })),
    );
  });
});

describe("the legacy code-review recipe reads the change as its user first", () => {
  it("asks, for every spec statement the PR adds or changes, what a person using that surface sees differently, and files a mismatch as a question rather than silence", () => {
    const prompt = promptOnOneLine("code-review");

    expect({
      asUser: prompt.includes("what a person using that surface"),
      neighbours: prompt.includes("the statements beside it"),
      question: prompt.includes("label it `question`"),
    }).toEqual({ asUser: true, neighbours: true, question: true });
  });

  it("names lint, types, formatting and tests as CI's verdict, read through lore_get_ci_failures first, and lets the review lint only to confirm a finding, never with --fix", () => {
    const prompt = promptOnOneLine("code-review");

    expect({
      ciJudges: prompt.includes("CI's verdict"),
      tool: prompt.includes("`lore_get_ci_failures`"),
      noFix: prompt.includes("Never `--fix`"),
      nothingElse: prompt.includes(
        "run no typecheck, formatter, test runner or other install",
      ),
    }).toEqual({ ciJudges: true, tool: true, noFix: true, nothingElse: true });
  });

  it("reads the diff once in place and never dumps it to a file to re-read", () => {
    expect(promptOnOneLine("code-review")).toContain(
      "Read the diff once, in place",
    );
  });

  it("queries context with the PR's subject, spec and surface, never with a description of reviewing", () => {
    const prompt = promptOnOneLine("code-review");

    expect({
      subject: prompt.includes("the PR title, the spec sections it touches"),
      reviewingQueryRuledOut: prompt.includes('not "PR review conventions"'),
    }).toEqual({ subject: true, reviewingQueryRuledOut: true });
  });

  it("reserves changes_requested for a defect in the changed code or a mismatch between the spec and what a person would expect, and says a question alone does not block", () => {
    const prompt = promptOnOneLine("code-review");

    expect({
      mismatch: prompt.includes(
        "a mismatch between what the spec says and what a person would expect",
      ),
      questionNoBlock: prompt.includes("A `question` alone never blocks"),
    }).toEqual({ mismatch: true, questionNoBlock: true });
  });
});

describe("the legacy code-review-recheck recipe judges the push, not the pull request", () => {
  it("reads the range since the sha the last verdict judged, rather than the whole PR again", () => {
    const prompt = promptOnOneLine("code-review-recheck");

    expect({
      named: prompt.includes("names the sha the last verdict judged"),
      range: prompt.includes("..HEAD` and judge that range"),
      whole: prompt.includes("When no sha is named, read `<DEFAULT>...HEAD`"),
    }).toEqual({ named: true, range: true, whole: true });
  });

  it("carries the same CI-verdict and read-once rules as the deep review, so a re-check lints only to confirm a finding, never with --fix", () => {
    const prompt = promptOnOneLine("code-review-recheck");

    expect({
      ci: prompt.includes("CI's verdict"),
      tool: prompt.includes("`lore_get_ci_failures`"),
      noFix: prompt.includes("Never `--fix`"),
      once: prompt.includes("Read each diff once, in place"),
    }).toEqual({ ci: true, tool: true, noFix: true, once: true });
  });

  it("queries context with the PR title and the surface the new commits change", () => {
    expect(promptOnOneLine("code-review-recheck")).toContain(
      "the PR title and the surface these commits change",
    );
  });
});

describe("test_policy on the review agent definitions", () => {
  it("declares LORE_TEST_POLICY none on code-review, code-review-recheck and code-review-refine, so a review pod cannot run tests, installs or builds at all", () => {
    const names = ["code-review", "code-review-recheck", "code-review-refine"];

    expect(
      names.map((name) => settingsOf(name).config.env.LORE_TEST_POLICY),
    ).toEqual(["none", "none", "none"]);
  });
});

describe("a change that adds and changes no test", () => {
  it("tells review-story to say in its summary that the tests cannot show what the change does, and to tell unchanged tests only as what already holds", () => {
    expect(promptOnOneLine("review-story")).toContain(
      "When no file in /workspace/tests.json has a `diff`, the change adds and changes no test, and the tests cannot show what it does: say so in the first sentence of `summary` and nowhere in `story`, whose every paragraph names the tests it tells, and tell what the unchanged tests assert as what already holds, never as what the change does",
    );
  });
});

describe("work that repeats", () => {
  it("tells review-implementation to report work that grows faster than the data it reads as a cost gap with its count, and to leave one read per record alone", () => {
    const prompt = promptOnOneLine("review-implementation");

    expect(
      [
        "`cost`: work the diff adds that grows faster than the data it has to read",
        "One such operation per record the job must read is the job's own size and no gap",
        "an operation inside a loop nested in another loop over outside records, so the count is their product, or the same item read again where an earlier read could be kept",
        "write it and how you reached it in `detail`, next to the count one read per record would make",
      ].filter((rule) => !prompt.includes(rule)),
    ).toEqual([]);
  });
});

describe("a caller who reaches what is not theirs", () => {
  it("tells review-implementation to follow every way in to who can send it and what they reach, and to report it as an access gap", () => {
    const prompt = promptOnOneLine("review-implementation");

    expect(
      [
        "`access`: a caller the diff lets reach or change what is not theirs",
        "name who can send it and follow what they get back or change",
        "a credential accepted for more than it was issued for",
        "a name or id compared in another form than it is stored, such as another letter case",
        "a list that leaves out the filter its siblings apply to what the caller may read",
        "write in `detail` who the caller is, what they send and what they reach",
      ].filter((rule) => !prompt.includes(rule)),
    ).toEqual([]);
  });
});

describe("what a failing call leaves behind", () => {
  it("tells review-implementation to take every call the diff adds failing halfway and report what is left behind as a failure gap", () => {
    const prompt = promptOnOneLine("review-implementation");

    expect(
      [
        "`failure`: what the diff leaves behind when a call it makes fails halfway",
        "take it failing, or timing out, at that point and follow the code",
        "a rejection nothing catches, so the process exits",
        "a mark, lock, claim, count or partial write set before the call and never undone when it throws",
        "A failure the code passes to its caller on purpose, with nothing set before it, is no gap",
      ].filter((rule) => !prompt.includes(rule)),
    ).toEqual([]);
  });
});

describe("the whole-diff reviewer looks for the three kinds too", () => {
  it.each(["code-review", "code-review-recheck"])(
    "tells %s to report work that repeats, a caller who reaches what is not theirs and what a failing call leaves behind as blocking issues",
    (agent) => {
      const prompt = promptOnOneLine(agent);

      expect(
        [
          "Three kinds of defect pass every test and the spec",
          'report each one you find as an `issue` with `"decoration":"blocking"`',
          "One such read per record the job must read is the job's own size",
          "name who can send it and follow what they get back or change",
          "a rejection nothing catches, so the process exits",
        ].filter((rule) => !prompt.includes(rule)),
      ).toEqual([]);
    },
  );
});

describe("a gap is posted on the line it is about, with a proposal", () => {
  it.each(["review-implementation", "review-issue"])(
    "tells %s to give every gap a kind, a location with path, line and side, and a proposal ready to paste, and to keep what matches out of the gaps",
    (agent) => {
      const prompt = promptOnOneLine(agent);

      expect(
        [
          "Each gap has `kind`, `subject`",
          "`location` (`path`, `line`, and `side`",
          "`proposal` (the change you propose, as code or test code only, ready to paste)",
          "What matches the story belongs in `summary` and is never a gap",
          "The `location` of a `missing_test` is always in a test file",
          "put it in `declined` with its `subject` and `reply`, the URL of that answer",
          "only a person's answer counts",
          "search it for an assertion that already proves the behaviour",
          "Open /workspace/tests.json and /workspace/code.json before you say anything about what they hold",
          "Never write that a file could not be opened or checked unless a command you ran on it failed",
        ].filter((rule) => !prompt.includes(rule)),
      ).toEqual([]);
    },
  );

  it.each(["code-review", "code-review-recheck"])(
    "hands the issue check of %s what the implementation check found, and tells it to report no gap that check already reports",
    (pipeline) => {
      const { stations } = pipelineOf(pipeline);

      expect({
        need: needOf(stations["review-issue"], "implementation_check"),
        told: promptOnOneLine("review-issue").includes(
          "Read /workspace/implementation-check.txt before you report a gap: it holds the gaps the implementation check already reported on this revision. Never report a difference it already reports, in other words, as another kind or at another line",
        ),
      }).toEqual({
        need: {
          name: "implementation_check",
          kind: "file",
          path: "implementation-check.txt",
        },
        told: true,
      });
    },
  );

  it("tells review-story to take the story from what the assertions prove, never from a title, a name or a comment", () => {
    expect(promptOnOneLine("review-story")).toContain(
      "A test's title, a variable name and a comment prove nothing: say only what would fail if the behaviour changed.",
    );
  });
});

describe("the review definitions' findings block", () => {
  it("shows a whole finding with path, line, label, decoration and subject in code-review and code-review-recheck, so no model guesses the shape (#2143's recheck lost every finding)", () => {
    const shapes = ["code-review", "code-review-recheck"].map((name) => {
      const prompt = settingsOf(name).prompt;

      return ['"path"', '"line"', '"label"', '"decoration"', '"subject"'].every(
        (field) => prompt.includes(field),
      );
    });

    expect(shapes).toEqual([true, true]);
  });
});

describe("what a review pod is given against the agent CLI's own limits", () => {
  const REVIEW_AGENTS = [
    ["code-review", "code-review"],
    ["code-review-recheck", "code-review-recheck"],
    ["code-review-reply", "code-review-refine"],
  ] as const;

  it("ships no experiments file and sets no GEMINI_EXP of its own, since the agent runtime sets the timeout since ai-agent-subsystem v0.11.8", () => {
    const shipped = REVIEW_AGENTS.map(([line, agent]) => ({
      file: pipelineOf(line).line.files?.gemini_exp,
      need: needOf(pipelineOf(line).stations[agent], "gemini_exp"),
      env: settingsOf(agent).config.env.GEMINI_EXP,
    }));

    expect(shipped).toEqual(
      REVIEW_AGENTS.map(() => ({
        file: undefined,
        need: undefined,
        env: undefined,
      })),
    );
  });

  it("reads every diff with --no-ext-diff, since the agent's shell sets an empty external diff", () => {
    expect({
      review: promptOnOneLine("code-review").includes(
        "git -C /workspace/target diff --no-ext-diff <DEFAULT>...HEAD",
      ),
      recheck: promptOnOneLine("code-review-recheck").includes(
        "git -C /workspace/target diff --no-ext-diff <that sha>..HEAD",
      ),
    }).toEqual({ review: true, recheck: true });
  });

  it("tells the review and the re-check to pass repo on every lore call", () => {
    const told = ["code-review", "code-review-recheck"].map((agent) =>
      promptOnOneLine(agent).includes(
        "Pass `repo` (the owner/name your task names above) on every `lore_*` call",
      ),
    );

    expect(told).toEqual([true, true]);
  });

  it("tells every review agent not to look for an issue file it was not given", () => {
    const told = REVIEW_AGENTS.map(([, agent]) =>
      promptOnOneLine(agent).includes(
        "When the file is not there, the pull request names no issue: do not look for one.",
      ),
    );

    expect(told).toEqual([true, true, true]);
  });

  it("sizes every agent that lints for eslint and npm ci: 500m CPU, 2Gi of memory requested and 8Gi at most, 6Gi of disk", () => {
    const linting = [
      "code-review",
      "code-review-recheck",
      "code-review-refine",
      "loop-sync",
      "loop-dod",
      "loop-tdd-round",
      "loop-fix-ci",
      "spec-draft",
      "spec-rework",
      "spec-upkeep-update-specs",
      "spec-upkeep-fix-ci",
      "onboard-author",
      "onboard-fix-ci",
    ];
    const size = {
      requests: { cpu: "500m", memory: "2Gi", "ephemeral-storage": "6Gi" },
      limits: { memory: "8Gi", "ephemeral-storage": "6Gi" },
    };

    expect(
      Object.fromEntries(
        linting.map((agent) => [agent, settingsOf(agent).config.pod_resources]),
      ),
    ).toEqual(Object.fromEntries(linting.map((agent) => [agent, size])));
  });

  it("sends no failed outcome of a review line to the exit, where the run would settle as success", () => {
    const failedToExit = [
      "code-review",
      "code-review-recheck",
      "code-review-reply",
    ]
      .map((id) => pipelineOf(id).line)
      .flatMap((line) =>
        line.edges.filter(
          (edge) => edge.on === "failed" && edge.to === line.exit,
        ),
      );

    expect(failedToExit).toEqual([]);
  });

  it("gives every outcome a station declares an edge out of its node, in every pipeline", () => {
    const missing = [...PIPELINES.values()].flatMap(outcomesWithoutEdge);

    expect(missing).toEqual([]);
  });

  it("retries a failed post-review once and gives the reply line one retry, so a second failure settles the run as iteration_max and not as success", () => {
    const retries = [
      ["code-review", "post-review"],
      ["code-review-recheck", "post-review"],
      ["code-review-reply", "read-review"],
      ["code-review-reply", "reply"],
      ["code-review-reply", "post-reply"],
    ].map(([line, node]) =>
      edgesOn(pipelineOf(line).line, node).find((edge) => edge.on === "failed"),
    );

    expect(retries).toEqual([
      {
        from: "post-review",
        to: "review-whole",
        on: "failed",
        iteration_max: 1,
      },
      {
        from: "post-review",
        to: "review-whole",
        on: "failed",
        iteration_max: 1,
      },
      {
        from: "read-review",
        to: "read-review",
        on: "failed",
        iteration_max: 1,
      },
      { from: "reply", to: "reply", on: "failed", iteration_max: 1 },
      { from: "post-reply", to: "reply", on: "failed", iteration_max: 1 },
    ]);
  });
});

function outcomesWithoutEdge({ line, stations }: Pipeline): string[] {
  return line.nodes.flatMap((node) => {
    const out = edgesOn(line, node.id);

    if (out.some((edge) => edge.on === "always")) {
      return [];
    }
    const covered = out.map((edge) => edge.on);
    const declared = stations[node.station ?? ""]?.outcomes ?? [];

    return declared
      .filter((outcome) => !covered.includes(outcome))
      .map((outcome) => `${line.id}: ${node.id} has no edge for ${outcome}`);
  });
}

function loadPipelines(): Map<string, Pipeline> {
  const folder = new URL("./", import.meta.url);
  const pipelines = readdirSync(folder)
    .filter((file) => file.endsWith(".yaml"))
    .map((file) =>
      withAgentDefinitions(
        parse(readFileSync(new URL(file, folder), "utf8")) as Pipeline,
      ),
    );

  return new Map(pipelines.map((pipeline) => [pipeline.line.id, pipeline]));
}

function pipelineOf(id: string): Pipeline {
  const pipeline = PIPELINES.get(id);

  enforceTrue(pipeline !== undefined, Error, `no floor pipeline ${id}`);

  return pipeline;
}

function subjectsOf(line: Pipeline["line"]): string[] {
  return Object.entries(line.args)
    .filter(([, arg]) => arg.subject)
    .map(([name]) => name);
}

function edgesOn(line: Pipeline["line"], from: string): Edge[] {
  return line.edges.filter((edge) => edge.from === from);
}

function needOf(station: Station | undefined, name: string): Need | undefined {
  return station?.needs.find((need) => need.name === name);
}

function settingsOf(name: string): AgentSettings {
  const settings = DEFAULT_AGENTS.get(name);

  enforceTrue(settings !== undefined, Error, `no agent definition ${name}`);

  return settings as unknown as AgentSettings;
}

function promptOnOneLine(name: string): string {
  return settingsOf(name).prompt.replace(/\s+/g, " ");
}

describe("the models the shipped agents run on", () => {
  it("names a Gemini model in every agent file but the three that write code, the six that plan and write specs, release-notes and spec-tickets-decompose, on claude-sonnet-5-5, and loop-test-review, on claude-opus-5-5", () => {
    expect(
      [...DEFAULT_AGENTS.entries()]
        .map(([agent, settings]) => [agent, String(settings.model)])
        .filter(([, model]) => !model.startsWith("gemini-"))
        .sort(),
    ).toEqual([
      ["loop-tdd-round", "claude-sonnet-5-5"],
      ["loop-test-review", "claude-opus-5-5"],
      ["onboard-author", "claude-sonnet-5-5"],
      ["plan-analyze", "claude-sonnet-5-5"],
      ["plan-sketch", "claude-sonnet-5-5"],
      ["plan-validate", "claude-sonnet-5-5"],
      ["release-notes", "claude-sonnet-5-5"],
      ["spec-analysis", "claude-sonnet-5-5"],
      ["spec-rework", "claude-sonnet-5-5"],
      ["spec-tickets-decompose", "claude-sonnet-5-5"],
      ["spec-upkeep-update-specs", "claude-sonnet-5-5"],
      ["spec-write", "claude-sonnet-5-5"],
    ]);
  });
});

describe("the prices the floor agents state", () => {
  it("prices every Gemini model's cache reads at a tenth of its input price, since Gemini caches a repeated prefix by itself and bills it so", () => {
    const geminiPrices = [...PIPELINES.values()]
      .flatMap((pipeline) => Object.entries(pipeline.agent_definitions ?? {}))
      .flatMap(([agent, definition]) =>
        Object.entries(definition.settings.prices ?? {}).map(
          ([model, price]) => ({ agent, model, price }),
        ),
      )
      .filter(({ model }) => model.startsWith("gemini-"));

    expect(
      geminiPrices.map(({ agent, model, price }) => ({
        agent,
        model,
        cache_read_per_million: price.cache_read_per_million,
      })),
    ).toEqual(
      geminiPrices.map(({ agent, model, price }) => ({
        agent,
        model,
        cache_read_per_million: price.input_per_million / 10,
      })),
    );
    expect(geminiPrices.length).toBeGreaterThan(0);
  });
});

describe("the implementation loop after GitHub rebased its branch", () => {
  it("goes from sync-start to done-check, sync-final to mark-ready and sync-pr to await-pr on rebased, so a pull request GitHub rebased waits for its new build instead of reaching fix-ci", () => {
    const { edges } = pipelineOf("implementation-loop").line;

    expect(
      ["sync-start", "sync-final", "sync-pr"].map(
        (from) =>
          edges.find((edge) => edge.from === from && edge.on === "rebased")?.to,
      ),
    ).toEqual(["done-check", "mark-ready", "await-pr"]);
  });
});

describe("the implementation loop's already-done check", () => {
  it("puts done-check between both sync steps and dod, ends the run at done when it finds the ticket resolved, and goes to dod otherwise", () => {
    const { edges } = pipelineOf("implementation-loop").line;
    const to = (from: string, on: string) =>
      edges.find((edge) => edge.from === from && edge.on === on)?.to;

    expect([
      to("sync-start", "success"),
      to("sync-start-rebase", "success"),
      to("done-check", "success"),
      to("done-check", "changes_requested"),
      to("done-check", "failed"),
    ]).toEqual(["done-check", "done-check", "brief", "done", "brief"]);
  });
});

describe("the implementation loop is briefed once", () => {
  const line = pipelineOf("implementation-loop");
  const station = (id: string) => line.stations[id];
  const need = (id: string, name: string) =>
    station(id)?.needs.find((declared) => declared.name === name);

  it("puts brief between done-check and dod, goes on to dod whether or not it built one, and declares the brief.md file it produces from the ticket", () => {
    const to = (from: string, on: string) =>
      line.line.edges.find((edge) => edge.from === from && edge.on === on)?.to;

    expect({
      from: [to("done-check", "success"), to("done-check", "failed")],
      on: [to("brief", "success"), to("brief", "failed")],
      kind: station("loop-brief")?.kind,
      needs: station("loop-brief")?.needs.map((declared) => declared.name),
      produces: station("loop-brief")?.produces,
    }).toMatchObject({
      from: ["brief", "brief"],
      on: ["dod", "dod"],
      kind: "service",
      needs: ["target", "ticket"],
      produces: [{ name: "brief", kind: "file", path: "brief.md" }],
    });
  });

  it("hands brief.md to dod, tdd-round, repair-build and fix-ci as an optional file, since an upkeep run starts past the brief", () => {
    expect(
      ["loop-dod", "loop-tdd-round", "loop-repair-build", "loop-fix-ci"].map(
        (id) => need(id, "brief"),
      ),
    ).toEqual(
      Array(4).fill({
        name: "brief",
        kind: "file",
        path: "brief.md",
        optional: true,
      }),
    );
  });
});

describe("the turn caps the loop and review agents carry", () => {
  it("caps tdd-round at 300 turns, dod and fix-ci at 200, review at 150, reply at 100, sync and re-check at 60, each above the most any visit of theirs took in the week to 2026-10-26", () => {
    const caps = {
      "loop-tdd-round": 300,
      "loop-dod": 200,
      "loop-fix-ci": 200,
      "code-review": 150,
      "code-review-refine": 100,
      "loop-sync": 60,
      "code-review-recheck": 60,
    };

    expect(
      Object.fromEntries(
        Object.keys(caps).map((agent) => [
          agent,
          settingsOf(agent).config.max_turns,
        ]),
      ),
    ).toEqual(caps);
  });
});

describe("the files the floor agents produce", () => {
  it("lists no agent file under the target/ clone, so no git add in it can commit one", () => {
    const insideClone = [...PIPELINES.values()]
      .flatMap((pipeline) => Object.entries(pipeline.stations))
      .filter(([, station]) => station.kind === "agent")
      .flatMap(([name, station]) =>
        station.produces.map((output) => `${name}:${output.path ?? ""}`),
      )
      .filter((entry) => entry.includes(":target/"));

    expect(insideClone).toEqual([]);
  });

  it("names every agent's produced file by its path placeholder and never the current directory, which is the root in the pod", () => {
    const agentStations = [...PIPELINES.values()]
      .flatMap((pipeline) => Object.values(pipeline.stations))
      .filter((station) => station.kind === "agent");
    const unnamed = agentStations.flatMap((station) =>
      station.produces
        .filter((output) => output.path !== undefined)
        .filter(
          (output) =>
            !promptOnOneLine(station.agent_definition ?? "").includes(
              `{${output.name}_path}`,
            ),
        )
        .map((output) => `${station.agent_definition}:${output.name}`),
    );
    const sayCurrentDirectory = agentStations
      .map((station) => station.agent_definition ?? "")
      .filter((name) => promptOnOneLine(name).includes("current directory"));

    expect({ unnamed, sayCurrentDirectory }).toEqual({
      unnamed: [],
      sayCurrentDirectory: [],
    });
  });
});

describe("the agents of every floor pipeline", () => {
  const AGENTS = [...PIPELINES.values()].flatMap((pipeline) =>
    Object.entries(pipeline.agent_definitions ?? {}).map(([name, agent]) => ({
      name,
      config: agent.settings.config as
        { skills_source?: string; disallowed_tools?: string[] } | undefined,
    })),
  );

  it("fetch their hooks and test guard from Lore's skills registry, never the floor's own", () => {
    const elsewhere = AGENTS.filter(
      (agent) => agent.config?.skills_source !== "${LORE_SKILLS_URL}",
    ).map((agent) => agent.name);

    expect(elsewhere).toEqual([]);
  });

  it("deny no tool, leaving the test guard as the only refusal", () => {
    const denying = AGENTS.filter(
      (agent) => agent.config?.disallowed_tools !== undefined,
    ).map((agent) => agent.name);

    expect(denying).toEqual([]);
  });
});

describe("the stations of every floor pipeline", () => {
  it("each say what they do in a description of 20 to 300 characters, the tooltip the run graph shows", () => {
    const undescribed = [...PIPELINES.values()].flatMap((pipeline) =>
      Object.entries(pipeline.stations)
        .filter(([, station]) => !describes(station.description))
        .map(([id]) => `${pipeline.line.id}: ${id}`),
    );

    expect(undescribed).toEqual([]);
  });
});

function describes(description: string | undefined): boolean {
  const length = description?.length ?? 0;

  return length >= 20 && length <= 300;
}

describe("the re-check settles the findings it was handed", () => {
  it("gives code-review-recheck's post-review the open_threads value as an optional need", () => {
    const { stations } = pipelineOf("code-review-recheck");

    expect(
      stations["post-review"].needs.find(
        (need) => need.name === "open_threads",
      ),
    ).toEqual({ name: "open_threads", kind: "value", optional: true });
  });
});

describe("the agent stations of every floor pipeline and their result line", () => {
  it("require a result line exactly when their agent's prompt ends the visit with LORE_NODE_RESULT or REVIEW_RESULT (otto #467's dod read one file and passed; four reviews cut off mid-verdict passed)", () => {
    const mismatched = [...PIPELINES.values()].flatMap((pipeline) =>
      Object.entries(pipeline.stations)
        .filter(([, station]) => station.kind === "agent")
        .filter(
          ([id, station]) =>
            (station.result_required ?? false) !==
            (endsWithResultLine(pipeline, station) &&
              !RESULT_IS_THE_PRODUCED_FILE.includes(
                `${pipeline.line.id}: ${id}`,
              )),
        )
        .map(([id]) => `${pipeline.line.id}: ${id}`),
    );

    expect(mismatched).toEqual([]);
  });

  it("requires no result line of spec-tickets-decompose, whose decomposition.json is its result and is checked by verify-implementation (five visits that wrote it and ended with an empty final message were failed on 2026-11-29)", () => {
    const { line, stations } = pipelineOf("spec-tickets");
    const decompose = stations["spec-tickets-decompose"];

    expect({
      resultRequired: decompose.result_required ?? false,
      produces: decompose.produces,
      next: line.edges.find(
        (edge) => edge.from === "decompose" && edge.on === "success",
      )?.to,
    }).toMatchObject({
      resultRequired: false,
      produces: [
        { name: "decomposition", kind: "file", path: "decomposition.json" },
      ],
      next: "verify-implementation",
    });
  });
});

const RESULT_IS_THE_PRODUCED_FILE = ["spec-tickets: spec-tickets-decompose"];

it("dedupes the verified decomposition against the filed tickets into a deduped decomposition and a report, never ending the run on a search", () => {
  const { line, stations } = pipelineOf("spec-tickets");
  const dedupe = stations["spec-tickets-dedupe"];

  expect({
    edges: line.edges.filter((edge) => edge.from === "dedupe"),
    needs: dedupe.needs?.map((need) => need.name),
    produces: dedupe.produces?.map((produced) => produced.name),
  }).toEqual({
    edges: [
      { from: "dedupe", to: "issues", on: "success" },
      { from: "dedupe", to: "failed", on: "failed" },
    ],
    needs: ["target", "verified_decomposition", "spec_path"],
    produces: ["deduped_decomposition", "dedupe_report"],
  });
});

function endsWithResultLine(pipeline: Pipeline, station: Station): boolean {
  const agent = pipeline.agent_definitions?.[station.agent_definition ?? ""];

  return /LORE_NODE_RESULT|REVIEW_RESULT/.test(agent?.settings.prompt ?? "");
}

it("sends spec-tickets back from issue-coverage to decompose for statements no task names, three times, and to issues once for a story that lists them wrongly", () => {
  const { line, stations } = pipelineOf("spec-tickets");

  expect({
    edges: line.edges.filter((edge) => edge.from === "issue-coverage"),
    outcomes: stations["spec-tickets-coverage"].outcomes,
  }).toEqual({
    edges: [
      { from: "issue-coverage", to: "done", on: "success" },
      {
        from: "issue-coverage",
        to: "decompose",
        on: "changes_requested",
        iteration_max: 3,
      },
      {
        from: "issue-coverage",
        to: "issues",
        on: "story_stale",
        iteration_max: 1,
      },
      { from: "issue-coverage", to: "failed", on: "failed" },
    ],
    outcomes: ["success", "changes_requested", "story_stale", "failed"],
  });
});

it("routes rejected implementation evidence back three times, gives filing the deduped artifact and coverage the verified one", () => {
  const { line, stations } = pipelineOf("spec-tickets");

  expect({
    verification: line.edges.filter(
      (edge) => edge.from === "verify-implementation",
    ),
    correction: needOf(
      stations["spec-tickets-decompose"],
      "implementation_report",
    ),
    filing: needOf(stations["spec-tickets-issues"], "deduped_decomposition"),
    storyCount: needOf(
      stations["spec-tickets-issues"],
      "verified_decomposition",
    ),
    coverage: needOf(
      stations["spec-tickets-coverage"],
      "verified_decomposition",
    ),
    summary: stations["spec-tickets-issues"].produces,
  }).toMatchObject({
    verification: [
      { from: "verify-implementation", to: "dedupe", on: "success" },
      {
        from: "verify-implementation",
        to: "decompose",
        on: "changes_requested",
        iteration_max: 3,
      },
      { from: "verify-implementation", to: "failed", on: "failed" },
    ],
    correction: { name: "implementation_report", optional: true },
    filing: { name: "deduped_decomposition" },
    storyCount: { name: "verified_decomposition" },
    coverage: { name: "verified_decomposition" },
    summary: [{ name: "ticketing_result", kind: "file" }],
  });
});

it("sends a write pod that failed to the assemble join, and never back to write, whose retried visit would have no item", () => {
  const { line } = pipelineOf("plan-approve");
  const fromWrite = edgesOn(line, "write");

  expect({
    onFailed: fromWrite.filter((edge) => edge.on === "failed"),
    intoWrite: line.edges.filter((edge) => edge.to === "write"),
  }).toEqual({
    onFailed: [{ from: "write", to: "assemble", on: "failed" }],
    intoWrite: [{ from: "split-sections", to: "write", on: "success" }],
  });
});

it("routes dod to open-pr only on success, retries dod once on failed, and sends changes_requested and the three parked unclear outcomes straight to done", () => {
  const { line } = pipelineOf("implementation-loop");

  expect({
    dod: edgesOn(line, "dod"),
    openPr: edgesOn(line, "open-pr"),
  }).toEqual({
    dod: [
      { from: "dod", to: "open-pr", on: "success" },
      { from: "dod", to: "dod", on: "failed", iteration_max: 1 },
      { from: "dod", to: "done", on: "changes_requested" },
      { from: "dod", to: "done", on: "story_unclear", park: true },
      { from: "dod", to: "done", on: "rule_unclear", park: true },
      { from: "dod", to: "done", on: "decision_needed", park: true },
    ],
    openPr: [
      { from: "open-pr", to: "tdd-round", on: "success" },
      { from: "open-pr", to: "open-pr", on: "failed", iteration_max: 1 },
    ],
  });
});

it("walks plan-approve from open-spec-pr through merged to done, and sends merged rework through rework back to qa-answer", () => {
  const { line } = pipelineOf("plan-approve");

  expect(
    ["open-spec-pr", "merged", "rework"].flatMap((node) => edgesOn(line, node)),
  ).toEqual([
    { from: "open-spec-pr", to: "merged", on: "success" },
    { from: "open-spec-pr", to: "failed", on: "failed" },
    { from: "merged", to: "done", on: "success" },
    { from: "merged", to: "plan-handback", on: "changes_requested" },
    { from: "merged", to: "rework", on: "rework" },
    { from: "merged", to: "done", on: "failed" },
    { from: "rework", to: "qa-answer", on: "success" },
    {
      from: "rework",
      to: "analyse-specs",
      on: "changes_requested",
      iteration_max: 1,
    },
    { from: "rework", to: "rework", on: "failed", iteration_max: 1 },
  ]);
});

it("bounds every edge between two different nodes of plan-approve and spec-tickets that no person decides, keeps merged as plan-approve's only human step, and enters rework only from merged", () => {
  const boundedOf = (id: string) =>
    pipelineOf(id)
      .line.edges.filter(
        (edge) => edge.from !== edge.to && edge.iteration_max !== undefined,
      )
      .map((edge) => `${edge.from}->${edge.to}=${edge.iteration_max}`)
      .sort();
  const approve = pipelineOf("plan-approve");

  expect({
    approveBounds: boundedOf("plan-approve"),
    ticketBounds: boundedOf("spec-tickets"),
    humanSteps: approve.line.nodes
      .filter(
        (node) =>
          node.station !== undefined &&
          approve.stations[node.station]?.kind === "human",
      )
      .map((node) => node.id),
    reworkEntries: approve.line.edges
      .filter((edge) => edge.to === "rework" && edge.from !== "rework")
      .map((edge) => `${edge.from}:${edge.on}`),
  }).toEqual({
    approveBounds: [
      "assemble->split-sections=5",
      "draft->analyse-specs=1",
      "qa-gate->qa-recheck=5",
      "qa-gate->split-sections=5",
      "qa-questions->qa-generate=2",
      "qa-recheck->qa-gate=5",
      "rework->analyse-specs=1",
    ],
    ticketBounds: [
      "issue-coverage->decompose=3",
      "issue-coverage->issues=1",
      "issues->decompose=1",
      "verify-implementation->decompose=3",
    ],
    humanSteps: ["merged"],
    reworkEntries: ["merged:rework"],
  });
});

it("tells fix-review's loop-fix-review agent to read Lore findings and people's review comments from round-brief.md, fix every finding, answer questions from the code alone, push without force, and hand thread_replies with resolve and last_comment_id to the reply-threads service station", () => {
  const {
    line,
    stations,
    agent_definitions: agents,
  } = pipelineOf("implementation-loop");
  const stationOf = (nodeId: string) =>
    line.nodes.find((node) => node.id === nodeId)!.station!;
  const fixReview = stations[stationOf("fix-review")];
  const replyThreads = stations[stationOf("reply-threads")];
  const prompt = agents![fixReview.agent_definition!].settings.prompt.replace(
    /\s+/g,
    " ",
  );

  expect({
    fixReviewKind: fixReview.kind,
    fixReviewProduces: fixReview.produces.map(({ name, kind }) => ({
      name,
      kind,
    })),
    replyThreadsKind: replyThreads.kind,
    replyThreadsNeeds: needOf(replyThreads, "thread_replies"),
    readsRoundBrief: prompt.includes("Read `/workspace/round-brief.md`."),
    readsLoreFindings: prompt.includes(
      "`Lore's review asked for changes`: findings, each at the file and line it names.",
    ),
    readsPeopleComments: prompt.includes(
      "`People's review comments`: one heading per review thread, carrying the thread id, the id of the comment to reply to and the id of its last comment, then what was written.",
    ),
    fixesEachFinding: prompt.includes(
      "A finding or comment that asks for a change: make it. Fix EVERY one in this visit.",
    ),
    answersQuestionFromCode: prompt.includes(
      "A comment that asks a question: answer it from the code. Do NOT change code for it.",
    ),
    pushesHead: prompt.includes(
      "`git -C /workspace/target push origin HEAD`. Never force.",
    ),
    resolvesFixedThreadsOnly: prompt.includes(
      "Set `resolve` to true only where a commit you pushed does what the thread asked; an answer or a question leaves it false.",
    ),
    namesLastCommentRead: prompt.includes(
      'Each entry also carries `last_comment_id`, the "last comment" id of its heading.',
    ),
    emitsThreadReplies: prompt.includes(
      "`thread_replies` a JSON string of the list:",
    ),
  }).toEqual({
    fixReviewKind: "agent",
    fixReviewProduces: [{ name: "thread_replies", kind: "value" }],
    replyThreadsKind: "service",
    replyThreadsNeeds: { name: "thread_replies", kind: "value" },
    readsRoundBrief: true,
    readsLoreFindings: true,
    readsPeopleComments: true,
    fixesEachFinding: true,
    answersQuestionFromCode: true,
    pushesHead: true,
    resolvesFixedThreadsOnly: true,
    namesLastCommentRead: true,
    emitsThreadReplies: true,
  });
});
