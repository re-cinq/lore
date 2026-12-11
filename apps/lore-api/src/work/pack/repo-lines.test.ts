import { describe, expect, it } from "vitest";
import type { RepoPackSync } from "@re-cinq/lore-shared/models/repo-pack-sync.js";
import { InMemoryRepoPackSyncs } from "@re-cinq/lore-shared/project/repo-pack-syncs/repo-pack-syncs-memory.js";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { InMemoryFloorRuns } from "@re-cinq/lore-shared/project/runs/runs-memory.js";
import { FloorLines } from "./repo-lines-floor.fixtures.js";
import { listRepoLines, startRepoLine } from "./repo-lines.js";

const REPO = "acme/widgets";

const CODE_REVIEW_BODY = {
  entry: "review",
  exit: "review",
  args: {},
  nodes: [{ id: "review" }],
  edges: [],
};

const REPO_ARG_BODY = {
  ...CODE_REVIEW_BODY,
  args: { repo: { kind: "git" as const, subject: true } },
};

async function setup(lines?: string[]) {
  const syncs = new InMemoryRepoPackSyncs();
  const floor = new InMemoryFloorRuns();
  const floorLines = new FloorLines("assembly_line");

  await floorLines.put("code-review", CODE_REVIEW_BODY);
  await floorLines
    .forRepo("github.com/acme/widgets")
    .put("code-review", CODE_REVIEW_BODY);

  if (lines) {
    await syncs.write(syncWith(lines));
  }

  return {
    syncs,
    floor,
    floorLines,
    deps: {
      syncs,
      runsOf: async (repo: string) => new FloorRuns(repo, floor),
      ownVersions: (repo: string) => floorLines.forRepo(repo),
      floorLines: () => floorLines,
      defaultBranch: async () => "main",
    },
  };
}

function syncWith(lines: string[]): RepoPackSync {
  return {
    repo: REPO,
    commit: "9a7b72d",
    belowVersion: null,
    appliedAt: new Date("2026-12-08T09:30:00.000Z"),
    agents: [],
    skills: [],
    lines,
    refusedFiles: [],
    error: null,
    errorAt: null,
  };
}

describe("listRepoLines", () => {
  it("lists triage-experiment of acme/widgets with its floor id", async () => {
    const { deps } = await setup(["triage-experiment"]);

    expect(await listRepoLines(deps, REPO)).toEqual([
      { name: "triage-experiment", floor_id: "acme-widgets-triage-experiment" },
    ]);
  });

  it("lists code-review, acme/widgets' own version of a line below, under the line's own id code-review", async () => {
    const { deps } = await setup(["code-review", "triage-experiment"]);

    expect(await listRepoLines(deps, REPO)).toEqual([
      { name: "code-review", floor_id: "code-review" },
      { name: "triage-experiment", floor_id: "acme-widgets-triage-experiment" },
    ]);
  });

  it("lists nothing for a repository that never synced", async () => {
    const { deps } = await setup();

    expect(await listRepoLines(deps, REPO)).toEqual([]);
  });
});

describe("startRepoLine", () => {
  it("starts acme-widgets-triage-experiment for acme/widgets by person 4242 and answers the run id", async () => {
    const { deps, floor } = await setup(["triage-experiment"]);

    const runId = await startRepoLine(deps, REPO, "triage-experiment", 4242);

    expect({ runId, run: await floor.runs.get(runId) }).toMatchObject({
      runId: "run-1",
      run: {
        run: {
          lineId: "acme-widgets-triage-experiment",
          repo: "github.com/acme/widgets",
          startItems: {
            started_by: { kind: "value", ref: "person:4242" },
          },
        },
      },
    });
  });

  it("starts code-review, acme/widgets' own version of a line below, under the id code-review for acme/widgets", async () => {
    const { deps, floor } = await setup(["code-review"]);

    const runId = await startRepoLine(deps, REPO, "code-review", 4242);

    expect((await floor.runs.get(runId))?.run).toMatchObject({
      lineId: "code-review",
      repo: "github.com/acme/widgets",
    });
  });

  it("starts acme-widgets-todo-report with repo acme/widgets at main beside started_by when the line declares a git arg repo", async () => {
    const { deps, floor, floorLines } = await setup(["todo-report"]);

    await floorLines.put("acme-widgets-todo-report", REPO_ARG_BODY);

    const runId = await startRepoLine(deps, REPO, "todo-report", 4242);

    expect((await floor.runs.get(runId))?.run.startItems).toEqual({
      started_by: { kind: "value", ref: "person:4242", by: "lore" },
      repo: {
        kind: "git",
        ref: "github.com/acme/widgets@main",
        by: "lore",
      },
    });
  });

  it("starts code-review with repo acme/widgets at main when acme/widgets' own version declares a git arg repo the line below does not", async () => {
    const { deps, floor, floorLines } = await setup(["code-review"]);

    await floorLines
      .forRepo("github.com/acme/widgets")
      .put("code-review", REPO_ARG_BODY);

    const runId = await startRepoLine(deps, REPO, "code-review", 4242);

    expect((await floor.runs.get(runId))?.run.startItems).toEqual({
      started_by: { kind: "value", ref: "person:4242", by: "lore" },
      repo: {
        kind: "git",
        ref: "github.com/acme/widgets@main",
        by: "lore",
      },
    });
  });

  it("starts a line that declares no repo arg with started_by alone", async () => {
    const { deps, floor, floorLines } = await setup(["todo-report"]);

    await floorLines.put("acme-widgets-todo-report", CODE_REVIEW_BODY);

    const runId = await startRepoLine(deps, REPO, "todo-report", 4242);

    expect((await floor.runs.get(runId))?.run.startItems).toEqual({
      started_by: { kind: "value", ref: "person:4242", by: "lore" },
    });
  });

  it("starts the line with the schedule as its starter when no person asked", async () => {
    const { deps, floor } = await setup(["triage-experiment"]);

    const runId = await startRepoLine(
      deps,
      REPO,
      "triage-experiment",
      undefined,
    );

    expect((await floor.runs.get(runId))?.run.startItems).toEqual({
      started_by: { kind: "value", ref: "schedule", by: "lore" },
    });
  });

  it("refuses with 404 naming second-experiment when the sync lists only triage-experiment, starting nothing", async () => {
    const { deps, floor } = await setup(["triage-experiment"]);

    await expect(
      startRepoLine(deps, REPO, "second-experiment", 4242),
    ).rejects.toMatchObject({
      output: { statusCode: 404 },
      message: "acme/widgets has no line second-experiment",
    });
    expect(await floor.runs.list({ open: true }, {})).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it("refuses with 404 for a repository that never synced", async () => {
    const { deps } = await setup();

    await expect(
      startRepoLine(deps, REPO, "triage-experiment", 4242),
    ).rejects.toMatchObject({ output: { statusCode: 404 } });
  });
});
