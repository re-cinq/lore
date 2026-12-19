import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FloorProblem } from "@re-cinq/floor-client";
import {
  fileOf,
  pipelineOf,
  readPipelineFile,
  writePipelineFile,
} from "@re-cinq/floor-pipeline";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  pipelineOfText,
  seedFloorPipelines,
  withEnvironment,
  type SeedDeps,
} from "./seed-floor-pipelines.js";

const FIXED_ENV = {
  LORE_AGENT_IMAGE: "ghcr.io/re-cinq/agent:1",
  LORE_SKILLS_URL: "https://skills.example",
  LORE_MCP_URL: "https://mcp.example/mcp",
  LORE_COMMIT_AUTHOR_NAME: "Acme Bot",
  LORE_COMMIT_AUTHOR_EMAIL: "bot@acme.example",
};

const PIPELINES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../libs/assembly-lines/src/floor-pipelines",
);

function realFiles() {
  return readdirSync(PIPELINES_DIR)
    .filter((name) => name.endsWith(".yaml"))
    .map((name) => ({
      name,
      text: readFileSync(path.join(PIPELINES_DIR, name), "utf-8"),
    }));
}

function fakeFloor(held: string[], packLines: string[] = []) {
  const imported: string[] = [];
  const deps: SeedDeps = {
    packLines: async () => packLines,
    files: async () => [
      { name: "a.yaml", text: "line:\n  id: code-review\n" },
      { name: "b.yaml", text: "line:\n  id: lore-run-settled\n" },
    ],
    env: {},
    heldAgentDefinitions: async () => [],
    importPipeline: async (pipeline) => {
      const id = pipeline.line?.id ?? "";

      imported.push(id);

      return [{ kind: "assembly-lines", id, changed: !held.includes(id) }];
    },
  };

  return { deps, imported };
}

interface StationBody {
  outcomes: string[];
}

interface LineBody {
  nodes: Array<{ id: string; station?: string }>;
  edges: Array<{
    from: string;
    to: string;
    on: string;
    iterationMax?: number;
  }>;
}

describe("withEnvironment", () => {
  it("fills ${LORE_MCP_URL} with the value given", () => {
    expect(withEnvironment("url: ${LORE_MCP_URL}", FIXED_ENV)).toEqual(
      "url: https://mcp.example/mcp",
    );
  });

  it("throws naming LORE_AGENT_IMAGE when it is unset", () => {
    expect(() => withEnvironment("image: ${LORE_AGENT_IMAGE}", {})).toThrow(
      new Error("LORE_AGENT_IMAGE is not set, and a pipeline names it"),
    );
  });
});

function codeReviewOnFloor(held: string[]) {
  const imported: string[][] = [];
  const deps: SeedDeps = {
    packLines: async () => [],
    files: async () =>
      realFiles().filter((file) => file.name === "code-review.yaml"),
    env: FIXED_ENV,
    heldAgentDefinitions: async () => held,
    importPipeline: async (pipeline) => {
      imported.push(pipeline.agentDefinitions.map((named) => named.id));

      return [];
    },
  };

  return { deps, imported };
}

describe("seedFloorPipelines", () => {
  it("preserves the whole-diff reviewer the floor holds and seeds the three story review agents and the documents check", async () => {
    const { deps, imported } = codeReviewOnFloor(["code-review"]);

    await seedFloorPipelines(deps);

    expect(imported).toEqual([
      ["review-story", "review-implementation", "review-issue", "review-docs"],
    ]);
  });

  it("seeds the three story review agents, the documents check and the whole-diff reviewer on an empty floor", async () => {
    const { deps, imported } = codeReviewOnFloor([]);

    await seedFloorPipelines(deps);

    expect(imported).toEqual([
      [
        "review-story",
        "review-implementation",
        "review-issue",
        "review-docs",
        "code-review",
      ],
    ]);
  });

  it("puts both pipelines and reports only lore-run-settled as changed when the floor holds code-review as written", async () => {
    const { deps, imported } = fakeFloor(["code-review"]);

    expect(await seedFloorPipelines(deps)).toEqual({
      changed: ["assembly-lines/lore-run-settled"],
      failed: [],
    });
    expect(imported).toEqual(["code-review", "lore-run-settled"]);
  });

  it("reports both lines as changed on a floor that holds neither", async () => {
    const { deps } = fakeFloor([]);

    expect(await seedFloorPipelines(deps)).toEqual({
      changed: [
        "assembly-lines/code-review",
        "assembly-lines/lore-run-settled",
      ],
      failed: [],
    });
  });

  it("puts only lore-run-settled when the pack holds its own code-review line", async () => {
    const { deps, imported } = fakeFloor([], ["code-review"]);

    expect(await seedFloorPipelines(deps)).toEqual({
      changed: ["assembly-lines/lore-run-settled"],
      failed: [],
    });
    expect(imported).toEqual(["lore-run-settled"]);
  });

  it("reports nothing changed when the floor holds every pipeline as written", async () => {
    const { deps } = fakeFloor(["code-review", "lore-run-settled"]);

    expect(await seedFloorPipelines(deps)).toEqual({ changed: [], failed: [] });
  });

  it("puts b.yaml and reports a.yaml as failed when the floor refuses a.yaml", async () => {
    const { deps, imported } = fakeFloor([]);
    const put = deps.importPipeline;

    deps.importPipeline = (pipeline) =>
      pipeline.line?.id === "code-review"
        ? Promise.reject(new Error("invalid station body"))
        : put(pipeline);

    expect(await seedFloorPipelines(deps)).toEqual({
      changed: ["assembly-lines/lore-run-settled"],
      failed: [{ name: "a.yaml", reason: "invalid station body" }],
    });
    expect(imported).toEqual(["lore-run-settled"]);
  });

  it("reports the floor's problem list with its title when the floor refuses a line body as invalid", async () => {
    const { deps } = fakeFloor([]);
    const refusal = new FloorProblem(
      {
        type: "about:blank",
        title: "invalid line body",
        status: 400,
        errors: [
          'node "plan-grounding" needs "target" (bound as "base") as kind "git", which nothing in the line seeds',
          'node "validate" needs "target" (bound as "base") as kind "git", which nothing in the line seeds',
        ],
      },
      { method: "POST", path: "/assembly-lines" },
    );

    deps.importPipeline = () => Promise.reject(refusal);

    expect(await seedFloorPipelines(deps)).toEqual({
      changed: [],
      failed: [
        {
          name: "a.yaml",
          reason:
            'the floor refused POST /assembly-lines with 400: invalid line body: node "plan-grounding" needs "target" (bound as "base") as kind "git", which nothing in the line seeds; node "validate" needs "target" (bound as "base") as kind "git", which nothing in the line seeds',
        },
        {
          name: "b.yaml",
          reason:
            'the floor refused POST /assembly-lines with 400: invalid line body: node "plan-grounding" needs "target" (bound as "base") as kind "git", which nothing in the line seeds; node "validate" needs "target" (bound as "base") as kind "git", which nothing in the line seeds',
        },
      ],
    });
  });

  it("marks a.yaml as unreached when the put never got an answer or the floor answered 503, and leaves a 400 unmarked", async () => {
    const { deps } = fakeFloor([]);
    const asked = { method: "POST", path: "/assembly-lines" };
    const answers: unknown[] = [
      new TypeError("fetch failed"),
      new FloorProblem(
        { type: "about:blank", title: "unavailable", status: 503 },
        asked,
      ),
      new FloorProblem(
        { type: "about:blank", title: "invalid line body", status: 400 },
        asked,
      ),
    ];
    const seen: Array<boolean | undefined> = [];

    for (const answer of answers) {
      deps.importPipeline = () => Promise.reject(answer);
      seen.push((await seedFloorPipelines(deps)).failed[0].unreached);
    }

    expect(seen).toEqual([true, true, undefined]);
  });

  it("marks a.yaml as unreached when the put timed out", async () => {
    const { deps } = fakeFloor([]);
    const timeout = new Error("timed out");

    timeout.name = "TimeoutError";
    deps.importPipeline = () => Promise.reject(timeout);

    expect((await seedFloorPipelines(deps)).failed[0].unreached).toBe(true);
  });

  it("marks a.yaml as unreached for a 502 and a 504, and leaves it unmarked when the floor answered 500 or the put threw a TypeError of its own", async () => {
    const { deps } = fakeFloor([]);
    const answered = (status: number) =>
      new FloorProblem(
        { type: "about:blank", title: "answer", status },
        { method: "POST", path: "/assembly-lines" },
      );
    const answers: unknown[] = [
      answered(502),
      answered(504),
      answered(500),
      new TypeError("puts is not iterable"),
    ];
    const seen: Array<boolean | undefined> = [];

    for (const answer of answers) {
      deps.importPipeline = () => Promise.reject(answer);
      seen.push((await seedFloorPipelines(deps)).failed[0].unreached);
    }

    expect(seen).toEqual([true, true, undefined, undefined]);
  });

  it("names a station two pipelines share once", async () => {
    const { deps } = fakeFloor([]);
    const shared = { kind: "stations", id: "post-review", changed: true };

    deps.importPipeline = () => Promise.resolve([shared]);

    expect(await seedFloorPipelines(deps)).toEqual({
      changed: ["stations/post-review"],
      failed: [],
    });
  });
});

describe("the pipeline files shipped in libs/assembly-lines", () => {
  const pipelines = realFiles().map((file) =>
    pipelineOfText(file.text, FIXED_ENV),
  );
  const issueTriage = () =>
    pipelines.find((one) => one.line?.id === "issue-triage");
  const issueTriageLine = () =>
    issueTriage()?.line?.body as unknown as LineBody;
  const issueTriageOutcomes = () =>
    (
      issueTriage()?.stations.find((one) => one.id === "triage-verify")
        ?.body as unknown as StationBody
    ).outcomes;
  const edgeTarget = (line: LineBody, from: string, outcome: string) =>
    line.edges.find((edge) => edge.from === from && edge.on === outcome)?.to;

  it("declare the lines auto-merge, code-review, code-review-recheck, code-review-reply, daily-digest, feature-planning, implementation-loop, issue-triage, lore-run-settled, merge, onboard, plan-approve, plan-create, plan-prototype, plan-refine, plan-validate, release, spec-tickets, spec-upkeep and weekly-changelog", () => {
    expect(pipelines.map((pipeline) => pipeline.line?.id).sort()).toEqual([
      "auto-merge",
      "code-review",
      "code-review-recheck",
      "code-review-reply",
      "daily-digest",
      "feature-planning",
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

  it("declares issue-triage human-gate as a kind: human station with route '{args.issue_url}'", () => {
    const issueTriage = pipelines.find((p) => p.line?.id === "issue-triage");
    const humanGate = issueTriage?.stations.find((s) => s.id === "human-gate");

    expect(humanGate?.body.kind).toBe("human");
    expect(humanGate?.body.route).toBe("{args.issue_url}");
  });

  it("routes issue-triage human-gate's success edge to done", () => {
    const issueTriage = pipelines.find((p) => p.line?.id === "issue-triage");

    type LineBody = {
      edges: Array<{ from: string; to: string; on: string }>;
    };
    const body = issueTriage?.line?.body as LineBody | undefined;
    const successEdge = body?.edges.find(
      (e) => e.from === "human-gate" && e.on === "success",
    );

    expect(successEdge?.to).toBe("done");
  });

  it("routes every outcome triage-verify declares to a node issue-triage declares", () => {
    const line = issueTriageLine();
    const nodes = new Set(line.nodes.map((node) => node.id));
    const routed = issueTriageOutcomes().map((outcome) => ({
      outcome,
      to: edgeTarget(line, "verify", outcome),
    }));

    expect(routed).toEqual([
      { outcome: "success", to: "human-gate" },
      { outcome: "obsolete", to: "close-obsolete" },
      { outcome: "not-actionable", to: "label-not-actionable" },
      { outcome: "large-issue", to: "decompose" },
      { outcome: "failed", to: "label-failed" },
    ]);
    expect(routed.filter(({ to }) => !nodes.has(to ?? ""))).toEqual([]);
  });

  it("routes a large issue through decompose and triage-file-issues to done", () => {
    const line = issueTriageLine();

    expect({
      decompose: line.nodes.find(({ id }) => id === "decompose")?.station,
      fileIssues: line.nodes.find(({ id }) => id === "file-issues")?.station,
      decomposed: edgeTarget(line, "decompose", "success"),
      filed: edgeTarget(line, "file-issues", "success"),
      reworked: edgeTarget(line, "file-issues", "changes_requested"),
    }).toEqual({
      decompose: "triage-decompose",
      fileIssues: "triage-file-issues",
      decomposed: "file-issues",
      filed: "done",
      reworked: "decompose",
    });
  });

  it("gives agent loop-dod the commit author through config.env and no git identity line in its prompt", () => {
    const loopDod = pipelines
      .flatMap((one) => one.agentDefinitions)
      .find((named) => named.id === "loop-dod");
    const settings = (
      loopDod?.body as unknown as {
        settings: { prompt: string; config: { env: Record<string, string> } };
      }
    ).settings;

    expect({
      env: settings.config.env,
      promptSetsIdentity: settings.prompt.includes("git config --global"),
    }).toEqual({
      env: {
        GIT_AUTHOR_NAME: "Acme Bot",
        GIT_AUTHOR_EMAIL: "bot@acme.example",
        GIT_COMMITTER_NAME: "Acme Bot",
        GIT_COMMITTER_EMAIL: "bot@acme.example",
      },
      promptSetsIdentity: false,
    });
  });

  it("declares each station name with one body across every pipeline file, since the floor keeps the last one put", () => {
    const bodies = new Map<string, Set<string>>();

    for (const { id, body } of pipelines.flatMap((one) => one.stations)) {
      bodies.set(id, (bodies.get(id) ?? new Set()).add(JSON.stringify(body)));
    }

    expect(
      [...bodies].filter(([, declared]) => declared.size > 1).map(([id]) => id),
    ).toEqual([]);
  });

  it("starts issue-triage with implementation reconciliation before reproduction", () => {
    expect(issueTriage()?.line?.body).toMatchObject({
      entry: "load-implementation",
    });
    expect(
      [
        "implemented",
        "partial",
        "missing",
        "unproven",
        "needs-person",
        "changes_requested",
        "failed",
      ].map((outcome) =>
        edgeTarget(issueTriageLine(), "verify-implementation", outcome),
      ),
    ).toEqual([
      "close-obsolete",
      "reproduce",
      "reproduce",
      "reproduce",
      "human-gate",
      "assess-implementation",
      "label-failed",
    ]);
  });

  it("routes every reproduce outcome through its matching label node", () => {
    const line = issueTriageLine();
    const reproduce = issueTriage()?.stations.find(
      (station) => station.id === "triage-reproduce",
    )?.body as unknown as StationBody;
    const routed = reproduce.outcomes.map((outcome) => ({
      outcome,
      to: edgeTarget(line, "reproduce", outcome),
    }));
    const failed = line.edges.find(
      (edge) => edge.from === "reproduce" && edge.on === "failed",
    );

    expect(routed).toEqual([
      { outcome: "success", to: "label-reproduced" },
      { outcome: "unable-to-reproduce", to: "label-unable" },
      { outcome: "needs-reproduction", to: "label-needs-repro" },
      { outcome: "skipped", to: "label-skipped" },
      { outcome: "failed", to: "label-failed" },
    ]);
    const nodeIds = new Set(line.nodes.map(({ id }) => id));

    expect(routed.filter(({ to }) => !nodeIds.has(to ?? ""))).toEqual([]);
    expect(failed).toMatchObject({ iterationMax: 3, to: "label-failed" });
  });

  it("routes diagnose success through label-diagnosed to verify and retries failures three times", () => {
    const line = issueTriageLine();
    const diagnoseSuccess = edgeTarget(line, "diagnose", "success");
    const labelDiagnosed = edgeTarget(line, "label-diagnosed", "success");
    const diagnoseFailure = line.edges.find(
      (edge) => edge.from === "diagnose" && edge.on === "failed",
    );

    expect({ diagnoseSuccess, labelDiagnosed, diagnoseFailure }).toEqual({
      diagnoseSuccess: "label-diagnosed",
      labelDiagnosed: "verify",
      diagnoseFailure: {
        from: "diagnose",
        to: "label-failed",
        on: "failed",
        iterationMax: 3,
      },
    });
  });

  it("routes verified closure to done and unproven closure to human review", () => {
    const line = issueTriageLine();
    const node = line.nodes.find(
      (pipelineNode) => pipelineNode.id === "close-obsolete",
    );
    const service = issueTriage()?.stations.find(
      (station) => station.id === "close-issue",
    );
    const outgoing = line.edges.filter(
      (edge) => edge.from === "close-obsolete",
    );

    expect({
      station: node?.station,
      kind: service?.body.kind,
      outgoing,
    }).toEqual({
      station: "close-issue",
      kind: "service",
      outgoing: [
        { from: "close-obsolete", to: "done", on: "success" },
        { from: "close-obsolete", to: "human-gate", on: "unproven" },
        { from: "close-obsolete", to: "label-failed", on: "failed" },
      ],
    });
  });

  it("give every agent definition a non-empty prompt", () => {
    const prompts = pipelines
      .flatMap((pipeline) => pipeline.agentDefinitions)
      .map(
        (definition) => (definition.body.settings as { prompt: string }).prompt,
      );

    expect(prompts.every((prompt) => prompt.length > 0)).toBe(true);
  });

  it("put feature-planning exactly as a file carrying the same prompts inline would, trailing newline included", () => {
    const featurePlanning = pipelines.find(
      (pipeline) => pipeline.line?.id === "feature-planning",
    );

    enforceTrue(featurePlanning, Error, "no feature-planning pipeline");
    const inline = pipelineOf(
      readPipelineFile(writePipelineFile(fileOf(featurePlanning))),
    );

    expect(featurePlanning).toEqual(inline);
  });

  it("builds code-review-refine from its file alone: gemini-4-hydrogen, 20 minutes, the agent image and the MCP url the environment names", () => {
    const refine = pipelines
      .flatMap((pipeline) => pipeline.agentDefinitions)
      .find((definition) => definition.id === "code-review-refine");

    expect(refine?.body.settings).toMatchObject({
      model: "gemini-4-hydrogen",
      timeoutMinutes: 20,
      image: "ghcr.io/re-cinq/agent:1",
      config: {
        max_turns: 100,
        skills_source: "https://skills.example",
        mcp_servers: [{ name: "lore", url: "https://mcp.example/mcp" }],
      },
    });
  });
});

describe("the agent stations a shipped pipeline is put with", () => {
  it("carry resultRequired for loop-dod and loop-fix-ci, so the floor fails an agent that ends without a result line", () => {
    const loop = pipelineOfText(
      realFiles().find((file) => file.name === "implementation-loop.yaml")
        ?.text ?? "",
      FIXED_ENV,
    );

    expect(
      ["loop-dod", "loop-fix-ci"].map(
        (name) =>
          (
            loop.stations.find((station) => station.id === name)?.body as
              { resultRequired?: boolean } | undefined
          )?.resultRequired,
      ),
    ).toEqual([true, true]);
  });
});

it("serializes the review progress station with an empty produces array", () => {
  const review = realFiles().find(({ name }) => name === "code-review.yaml");

  enforceTrue(review, Error, "missing code review pipeline");
  const pipeline = pipelineOfText(review.text, FIXED_ENV);
  const progress = pipeline.stations.find(
    ({ id }) => id === "code-review-progress",
  );

  expect(progress?.body).toMatchObject({ kind: "service", produces: [] });
});
