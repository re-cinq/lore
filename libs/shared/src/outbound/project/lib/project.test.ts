import { afterEach, describe, it, expect, vi } from "vitest";
import { createProject } from "./project-factory.js";
import { Project } from "./project.js";
import { InMemoryFloorRuns } from "../runs/runs-memory.js";
import { InMemorySettings } from "../settings/settings-memory.js";
import { BACKLOG_LABEL_SEED } from "../../../domain/backlog/labels.js";
import { useMirrorOwner } from "../../floor/floor-client.js";
import { MirrorRefusal } from "../../floor/mirror-refusal.js";
import type { PgPool, DgraphClientPort } from "../../memory-store.js";

function fakePool(
  capture: Array<{ text: string; params?: unknown[] }>,
  rows: unknown[] = [],
): PgPool {
  return {
    query: async <T>(
      text: string,
      params?: unknown[],
    ): Promise<{ rows: T[] }> => {
      capture.push({ text, params });

      return { rows: rows as T[] as T[] };
    },
  };
}

const noDgraph = {} as DgraphClientPort;

describe("Project wiring", () => {
  it("builds the tasks port from the pg connection and queries bound to the repo", async () => {
    const capture: Array<{ text: string; params?: unknown[] }> = [];
    const project = await createProject(
      "re-cinq/lore",
      fakePool(capture),
      noDgraph,
      {},
    );

    await project.tasks.pendingTasks();

    expect(capture[0].params).toEqual([
      "re-cinq/lore",
      ["pending", "queued", "awaiting_approval"],
    ]);
  });

  it("reads settings through the wired pg settings port", async () => {
    const capture: Array<{ text: string; params?: unknown[] }> = [];
    const project = await createProject(
      "re-cinq/lore",
      fakePool(capture, [{ settings: {} }]),
      noDgraph,
      {},
    );

    await project.settings.rawSettings();

    expect(capture.at(-1)?.text).toContain("SELECT settings FROM lore.repos");
  });

  it("throws a clear error when a port was not provided in the map", () => {
    const project = new Project("re-cinq/lore", new Map(), {});

    expect(() => project.tasks).toThrow(
      new Error(
        'Project port "tasks" is not wired yet (pending its live adapter)',
      ),
    );
  });

  it("wires settings into agentDefs so resolve and list receive the repo's base_image", async () => {
    const seen: Array<{
      repo: string;
      name: string;
      baseImage?: string | null;
    }> = [];
    const ports = new Map<string, unknown>([
      [
        "agentDefs",
        {
          resolve: async (
            repo: string,
            name: string,
            baseImage?: string | null,
          ) => {
            seen.push({ repo, name, baseImage });

            return null;
          },
          list: async () => [],
        },
      ],
      [
        "settings",
        {
          rawSettings: async () => ({ base_image: "ghcr.io/re-cinq/base:1" }),
        },
      ],
    ]);
    const project = new Project("re-cinq/lore", ports, {});

    await project.agentDefs.resolve("loop-tdd");

    expect(seen).toEqual([
      {
        repo: "re-cinq/lore",
        name: "loop-tdd",
        baseImage: "ghcr.io/re-cinq/base:1",
      },
    ]);
  });

  it("starts an assembly line through the wired pg port with the repo filled in", async () => {
    const capture: Array<{ text: string; params?: unknown[] }> = [];
    const project = await createProject(
      "re-cinq/lore",
      fakePool(capture, [{ id: "al-1" }]),
      noDgraph,
      {},
    );

    const assemblyLineId = await project.assemblyRuns.start("implementation", {
      taskId: "task-9",
    });

    expect(assemblyLineId).toBe("al-1");
    expect(capture[0].text).toContain("INSERT INTO pipeline.assembly_runs");
    expect(capture[0].text).toContain("'assembly_run.start'");
    expect(capture[0].params).toEqual([
      "implementation",
      "task-9",
      "re-cinq/lore",
      null,
      null,
      "{}",
    ]);
  });

  it("starts code-review on re-cinq/lore through the runs port the providers hand in", async () => {
    const floor = new InMemoryFloorRuns();
    const project = await createProject(
      "re-cinq/lore",
      fakePool([]),
      noDgraph,
      {
        env: {},
        providers: { runs: floor },
      },
    );

    await project.runs.start("code-review", {
      startItems: {
        started_by: { kind: "value", ref: "schedule", by: "lore" },
      },
    });

    expect(
      await floor.runs.list({ repo: "github.com/re-cinq/lore" }),
    ).toMatchObject({
      items: [{ lineId: "code-review" }],
    });
  });

  it("refuses project.runs on re-cinq/lore when the process names no floor, whatever env the project acts with", async () => {
    const project = await createProject(
      "re-cinq/lore",
      fakePool([]),
      noDgraph,
      {
        env: {
          FLOOR_API_URL: "https://floor.example",
          FLOOR_SERVICE_TOKEN: "token",
        },
      },
    );

    await expect(project.runs.page()).rejects.toMatchObject({
      message:
        "Runs live on the floor, and this deployment has none: set FLOOR_API_URL and FLOOR_SERVICE_TOKEN to start or read them.",
      output: { statusCode: 503 },
    });
  });

  describe("on a process with a floor", () => {
    afterEach(() => {
      useMirrorOwner(null);
      vi.unstubAllEnvs();
    });

    it("starts re-cinq/lore's runs through the process's guarded floor client, which refuses while no mirror lookup is given", async () => {
      vi.stubEnv("FLOOR_API_URL", "http://floor.invalid");
      vi.stubEnv("FLOOR_SERVICE_TOKEN", "secret");
      const project = await createProject(
        "re-cinq/lore",
        fakePool([]),
        noDgraph,
        {
          env: {},
        },
      );

      await expect(
        project.runs.start("code-review", {
          startItems: {
            started_by: { kind: "value", ref: "schedule", by: "lore" },
          },
        }),
      ).rejects.toThrow(
        new MirrorRefusal(
          "no mirror lookup was given to this process: the floor starts nothing until it has one",
        ),
      );
    });
  });

  it("refuses project.loops.list on re-cinq/lore when lore.repos holds no row for it", async () => {
    const project = await createProject(
      "re-cinq/lore",
      fakePool([]),
      noDgraph,
      {
        env: {},
      },
    );

    await expect(project.loops.list()).rejects.toThrow(
      new Error("re-cinq/lore is not a repository Lore knows"),
    );
  });

  it("reads re-cinq/lore's digest sections through project.loops on a Project wired with no GitHub port", async () => {
    const project = new Project(
      "re-cinq/lore",
      new Map<string, unknown>([
        ["settings", new InMemorySettings([{ full_name: "re-cinq/lore" }])],
        ["runs", new InMemoryFloorRuns()],
      ]),
    );
    const sections = await project.loops.sections("digest", {
      posts: async () => [
        { runId: "run-9", status: "posted", postedAt: "2026-10-26T07:00:00Z" },
      ],
    });

    expect(sections.recent.map((row) => row.run_id)).toEqual(["run-9"]);
  });

  it("seeds the backlog labels through re-cinq/lore's GitHub port when project.loops switches the implementation loop on", async () => {
    const seeded: unknown[] = [];
    const project = new Project(
      "re-cinq/lore",
      new Map<string, unknown>([
        ["settings", new InMemorySettings([{ full_name: "re-cinq/lore" }])],
        ["runs", new InMemoryFloorRuns()],
        [
          "github",
          {
            createLabels: async (repo: string, labels: unknown[]) => {
              seeded.push(repo, ...labels);
            },
          },
        ],
      ]),
    );

    await project.loops.switch({ key: "implementation", enabled: true });

    expect(seeded).toEqual(["re-cinq/lore", ...BACKLOG_LABEL_SEED]);
  });

  it("lists re-cinq/lore's plans from lore.plans through the wired pg records", async () => {
    const capture: Array<{ text: string; params?: unknown[] }> = [];
    const project = await createProject(
      "re-cinq/lore",
      fakePool(capture),
      noDgraph,
      { env: {} },
    );

    await project.plans.list();

    expect(capture).toMatchObject([
      {
        text: expect.stringContaining("FROM lore.plans"),
        params: ["re-cinq/lore"],
      },
    ]);
  });

  it("drafts plan p1 through re-cinq/lore's project.plans: plan.md stored and the planning line started on the wired floor, its saved story read from Postgres", async () => {
    const capture: Array<{ text: string; params?: unknown[] }> = [];
    const floor = new InMemoryFloorRuns();
    const project = await createProject(
      "re-cinq/lore",
      fakePool(capture),
      noDgraph,
      { env: {}, providers: { runs: floor } },
    );

    await project.plans
      .verbs({
        snapshotOf: async () => ({ planMarkdown: "# Plan p1" }),
        github: async () => ({
          repo: {
            branchExists: async () => true,
            createBranch: async () => undefined,
            defaultBranch: async () => "main",
          },
          pulls: project.pulls,
        }),
      })
      .draft(
        { id: "p1", repo: "re-cinq/lore", title: "Plan p1", status: "draft" },
        { known: "", createdBy: "gedaiu" },
      );

    const [planMd] = floor.stored.keys();

    expect({
      stored: [...floor.stored.values()].map((bytes) =>
        new TextDecoder().decode(bytes),
      ),
      runs: (await floor.runs.list({ repo: "github.com/re-cinq/lore" })).items,
      storyRead: capture.map(({ params }) => params),
    }).toMatchObject({
      stored: ["# Plan p1"],
      runs: [
        {
          lineId: "feature-planning",
          startItems: { plan_md: { ref: planMd }, plan_id: { ref: "p1" } },
        },
      ],
      storyRead: [["p1"]],
    });
  });

  it("reads re-cinq/lore's webhook status through its GitHub port, missing when the port lists no hooks", async () => {
    const asked: string[] = [];
    const project = new Project(
      "re-cinq/lore",
      new Map<string, unknown>([
        [
          "github",
          {
            listHooks: async (repo: string) => {
              asked.push(repo);

              return [];
            },
          },
        ],
      ]),
    );
    const url = "https://lore-events.gcp.re-cinq.com/api/events";

    expect({ status: await project.webhook.status(url), asked }).toEqual({
      status: { state: "missing", canonicalUrl: url },
      asked: ["re-cinq/lore"],
    });
  });
});
