import { describe, expect, it } from "vitest";
import { BACKLOG_LABEL_SEED } from "../../../domain/backlog/labels.js";
import type { ReportedVisit } from "../../../domain/loops/credit-failure.js";
import type { LoopPause } from "../../../domain/loops/loop-pause.js";
import type { LoopRun } from "../../../domain/loops/loop-sections.js";
import type { UpkeepReads } from "../../../domain/loops/sections/spec-upkeep-sections.js";
import type { RunNodeAsk } from "../../floor/run-node-by-hand.js";
import {
  InMemorySettings,
  type SeedRepo,
} from "../settings/settings-memory.js";
import { Loops, type LoopsDeps } from "./loops.js";

const REPO = "re-cinq/lore";

const CREDIT_ERROR =
  "Your credit balance is too low to access the Anthropic API.";

const PAUSED_ON_RUN_7: LoopPause = {
  reason: CREDIT_ERROR,
  run_id: "run-7",
  at: "2026-12-01T10:00:00.000Z",
  until: null,
};

function scene(seed: Partial<SeedRepo> = {}) {
  const settings = new InMemorySettings([
    { full_name: REPO, onboarding_pr_merged: true, settings: {}, ...seed },
  ]);
  const seeded: unknown[] = [];
  const retried: RunNodeAsk[] = [];
  const visits: Record<string, ReportedVisit[]> = {
    "run-7": [
      {
        nodeId: "decompose",
        report: { outcome: "failed", error: CREDIT_ERROR },
      },
    ],
  };
  const deps: LoopsDeps = {
    settings,
    issues: {
      createLabels: async (labels) => {
        seeded.push(...labels);
      },
    },
    runs: {
      visits: async (runId) => visits[runId] ?? [],
      retryStation: async (ask) => {
        retried.push(ask);

        return { runId: ask.runId, pending: false };
      },
    },
  };

  return { settings, seeded, retried, deps, loops: new Loops(REPO, deps) };
}

describe("Loops", () => {
  it("lists re-cinq/lore's implementation loop on and held not_onboarded with pull request 12 before onboarding merged", async () => {
    const { loops } = scene({
      onboarding_pr_merged: false,
      onboarding_pr_url: "https://github.com/re-cinq/lore/pull/12",
      settings: { implementation_loop: { enabled: true } },
    });

    expect(
      (await loops.list()).find((loop) => loop.key === "implementation"),
    ).toMatchObject({
      enabled: true,
      paused: null,
      held: {
        guard: "not_onboarded",
        onboarding_pr_url: "https://github.com/re-cinq/lore/pull/12",
      },
    });
  });

  it("lists re-cinq/lore's tickets loop paused on run-7 for lack of credit", async () => {
    const { loops } = scene({
      settings: { loop_pauses: { tickets: PAUSED_ON_RUN_7 } },
    });

    expect(
      (await loops.list()).find((loop) => loop.key === "tickets"),
    ).toMatchObject({ paused: PAUSED_ON_RUN_7 });
  });

  it("refuses to list the loops of re-cinq/missing, which Lore does not know", async () => {
    const { deps } = scene();

    await expect(new Loops("re-cinq/missing", deps).list()).rejects.toThrow(
      new Error("re-cinq/missing is not a repository Lore knows"),
    );
  });

  it("switches re-cinq/lore's review loop on and forgets its pause", async () => {
    const { loops, settings } = scene({
      settings: { loop_pauses: { review: PAUSED_ON_RUN_7 } },
    });

    await loops.switch({ key: "review", enabled: true });

    expect(await settings.rawSettings(REPO)).toEqual({
      auto_review: true,
      loop_pauses: {},
    });
  });

  it("switches re-cinq/lore's tickets loop off and keeps its pause", async () => {
    const { loops, settings } = scene({
      settings: {
        spec_tickets: { enabled: true },
        loop_pauses: { tickets: PAUSED_ON_RUN_7 },
      },
    });

    await loops.switch({ key: "tickets", enabled: false });

    expect(await settings.rawSettings(REPO)).toEqual({
      spec_tickets: { enabled: false },
      loop_pauses: { tickets: PAUSED_ON_RUN_7 },
    });
  });

  it("seeds the backlog labels when re-cinq/lore's implementation loop is switched on", async () => {
    const { loops, seeded } = scene();

    await loops.switch({ key: "implementation", enabled: true });

    expect(seeded).toEqual(BACKLOG_LABEL_SEED);
  });

  it("switches re-cinq/lore's implementation loop on even when seeding its labels fails", async () => {
    const { settings, deps } = scene();
    const failing = new Loops(REPO, {
      ...deps,
      issues: {
        createLabels: () => Promise.reject(new Error("GitHub said 502")),
      },
    });

    await failing.switch({ key: "implementation", enabled: true });

    expect(await settings.rawSettings(REPO)).toMatchObject({
      implementation_loop: { enabled: true },
    });
  });

  it("pauses re-cinq/lore's upkeep loop on run-7", async () => {
    const { loops, settings } = scene();

    await loops.pause("upkeep", PAUSED_ON_RUN_7);

    expect(await settings.rawSettings(REPO)).toEqual({
      loop_pauses: { upkeep: PAUSED_ON_RUN_7 },
    });
  });

  it("resumes re-cinq/lore's tickets loop by running decompose of run-7 again as lore:loop-resume, then forgets its pause", async () => {
    const { loops, settings, retried } = scene({
      settings: { loop_pauses: { tickets: PAUSED_ON_RUN_7 } },
    });

    expect(await loops.resume("tickets")).toBe("run-7");
    expect(retried).toEqual([
      { runId: "run-7", nodeId: "decompose", actor: "lore:loop-resume" },
    ]);
    expect(await settings.rawSettings(REPO)).toEqual({ loop_pauses: {} });
  });

  it("keeps re-cinq/lore's tickets pause when the floor refuses to run decompose again", async () => {
    const { settings, deps } = scene({
      settings: { loop_pauses: { tickets: PAUSED_ON_RUN_7 } },
    });
    const refusing = new Loops(REPO, {
      ...deps,
      runs: {
        ...deps.runs,
        retryStation: () => Promise.reject(new Error("the floor refused")),
      },
    });

    await expect(refusing.resume("tickets")).rejects.toThrow(
      new Error("the floor refused"),
    );
    expect(await settings.rawSettings(REPO)).toEqual({
      loop_pauses: { tickets: PAUSED_ON_RUN_7 },
    });
  });
});

const NOW = new Date("2026-10-27T12:00:00.000Z");

const upkeepRun: LoopRun = {
  id: "run-1",
  subject_key: null,
  status: "failed",
  outcome: "failed",
  reason: "ci stayed red",
  created_at: "2026-10-26T10:00:00.000Z",
  pr_url: null,
  pipeline: [{ node_id: "await-ci", state: "failed" }],
};

const upkeepPull = {
  number: 40,
  title: "Spec upkeep 2026-10-26",
  url: "https://github.com/re-cinq/lore/pull/40",
  branch: "lore/spec-upkeep/2026-10-26",
};

function upkeepReads(over: Partial<UpkeepReads> = {}) {
  const asked: unknown[] = [];
  const reads: UpkeepReads = {
    runs: async (query) => {
      asked.push(query);

      return [upkeepRun];
    },
    openPulls: async () => [upkeepPull],
    mergedThisWeek: async () => [],
    ...over,
  };

  return { asked, reads };
}

describe("Loops.sections", () => {
  it("asks the implementation loop's tasks for 16 recent tickets when the page shows 15, and answers open run run-9", async () => {
    const { loops } = scene();
    const asked: unknown[] = [];
    const sections = await loops.sections(
      "implementation",
      {
        openIssues: async () => [],
        loopTasks: async (query) => {
          asked.push(query);

          return [];
        },
        issues: { openBlockers: async () => [], get: async () => null },
        openPullBranches: async () => [],
        currentRunIds: async () => ["run-9"],
        runIndex: async () => ({ runByTask: new Map(), nodeRows: [] }),
      },
      { limits: { recent: 15 } },
    );

    expect({ asked, current_run_ids: sections.current_run_ids }).toEqual({
      asked: [{ openIssueNumbers: [], recentLimit: 16 }],
      current_run_ids: ["run-9"],
    });
  });

  it("reads spec-upkeep's 12 newest runs, parks the failed run of 2026-10-26 and lists open #40 as awaiting merge", async () => {
    const { loops } = scene();
    const { asked, reads } = upkeepReads();
    const sections = await loops.sections("upkeep", reads, { now: NOW });

    expect({
      asked,
      parked: sections.parked.map((row) => [row.ref, row.blocked]),
      awaiting: sections.awaiting_merge.map((row) => row.ref),
    }).toEqual({
      asked: [{ line: "spec-upkeep", limit: 12 }],
      parked: [["2026-10-26", "ci stayed red"]],
      awaiting: ["#40"],
    });
  });

  it("reads spec-tickets' 40 newest runs and the skipped merges since 2026-10-20, a week before now", async () => {
    const { loops } = scene();
    const asked: unknown[] = [];
    const sections = await loops.sections(
      "tickets",
      {
        runs: async (query) => {
          asked.push(query);

          return [];
        },
        skips: async (since) => {
          asked.push(since);

          return [];
        },
      },
      { now: NOW },
    );

    expect({ asked, sections }).toEqual({
      asked: [{ line: "spec-tickets", limit: 40 }, "2026-10-20T12:00:00.000Z"],
      sections: {
        current: [],
        backlog: [],
        parked: [],
        awaiting_merge: [],
        recent: [],
      },
    });
  });

  it("gathers 13 of re-cinq/lore's 20 settled reviews when the page asks for 12", async () => {
    const { loops } = scene();
    const settled = Array.from({ length: 20 }, (_, at) => ({
      ...upkeepRun,
      id: `review-${at}`,
      blueprint_name: "code-review",
      args_pr_number: 100 + at,
      pr_url: `https://github.com/re-cinq/lore/pull/${100 + at}`,
      status: "finished",
      outcome: "success",
    }));

    const sections = await loops.sections(
      "review",
      {
        runs: async (query) => (query.line === "code-review" ? settled : []),
        openPulls: async () => [],
      },
      { limits: { recent: 12 } },
    );

    expect(sections.recent.map((row) => row.run_id)).toEqual(
      Array.from({ length: 13 }, (_, at) => `review-${at}`),
    );
  });

  it("takes #7 from Re-Cinq/Lore's own branch into the merge backlog, leaves fork #8 out", async () => {
    const { loops } = scene();
    const opened = {
      repo: REPO,
      title: "Change",
      branch: "change",
      state: "open" as const,
      labels: [],
      createdAt: "2026-10-27T11:00:00Z",
    };

    const sections = await loops.sections(
      "merge",
      {
        runs: async () => [],
        openPulls: async () => [
          {
            ...opened,
            number: 7,
            url: "u7",
            headSha: "s7",
            headRepo: "Re-Cinq/Lore",
          },
          {
            ...opened,
            number: 8,
            url: "u8",
            headSha: "s8",
            headRepo: "someone/lore",
          },
        ],
        mergedThisWeek: async () => [],
        checksOf: async () => [
          {
            id: 1,
            name: "lore/code-review",
            status: "completed",
            conclusion: "success",
          },
        ],
        blocks: async () => [],
        settings: async () => ({}),
      },
      { now: NOW },
    );

    expect(sections.backlog.map((row) => row.pr_number)).toEqual([7]);
  });

  it("puts re-cinq/lore's #43, labelled triage: needs-triage, in the triage backlog", async () => {
    const { loops } = scene();

    const sections = await loops.sections("triage", {
      openRuns: async () => [],
      issues: {
        list: async (filter) =>
          filter.labels[0] === "triage: needs-triage"
            ? [{ number: 43, title: "Crash", labels: filter.labels }]
            : [],
        get: async () => null,
      },
    });

    expect(
      sections.backlog.map((row) => [row.issue_number, row.state]),
    ).toEqual([[43, "needs-triage"]]);
  });

  it("lists the digest posted on 2026-10-26 by run-9 under recent", async () => {
    const { loops } = scene();
    const sections = await loops.sections("digest", {
      posts: async () => [
        { runId: "run-9", status: "posted", postedAt: "2026-10-26T07:00:00Z" },
      ],
    });

    expect(sections.recent.map((row) => [row.ref, row.run_id])).toEqual([
      ["2026-10-26", "run-9"],
    ]);
  });

  it("rejects with the code host's error when re-cinq/lore's open pull requests cannot be read, answering no sections", async () => {
    const { loops } = scene();
    const { reads } = upkeepReads({
      openPulls: () => Promise.reject(new Error("GitHub unavailable")),
    });

    await expect(loops.sections("upkeep", reads, { now: NOW })).rejects.toThrow(
      new Error("GitHub unavailable"),
    );
  });

  it("rejects with the store's error when re-cinq/lore's digest posts cannot be read", async () => {
    const { loops } = scene();

    await expect(
      loops.sections("digest", {
        posts: () => Promise.reject(new Error("connection refused")),
      }),
    ).rejects.toThrow(new Error("connection refused"));
  });

  it("rejects with the code host's error when re-cinq/lore's open pull requests throw before reading, leaving the floor read that failed meanwhile handled", async () => {
    const { loops } = scene();
    const floorFailed = Promise.reject(new Error("floor unavailable"));
    const { reads } = upkeepReads({
      runs: () => floorFailed,
      openPulls: () => {
        throw new Error("GitHub not configured");
      },
    });

    await expect(loops.sections("upkeep", reads, { now: NOW })).rejects.toThrow(
      new Error("GitHub not configured"),
    );
  });

  it("reads no skipped merges once re-cinq/lore's spec-tickets runs cannot be read, rejecting with the floor's error", async () => {
    const { loops } = scene();
    const skipped: string[] = [];
    const sections = loops.sections(
      "tickets",
      {
        runs: () => Promise.reject(new Error("floor unavailable")),
        skips: async (since) => {
          skipped.push(since);

          return [];
        },
      },
      { now: NOW },
    );

    await expect(sections).rejects.toThrow(new Error("floor unavailable"));
    expect(skipped).toEqual([]);
  });
});
