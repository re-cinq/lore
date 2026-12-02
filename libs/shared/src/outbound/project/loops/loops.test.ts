import { describe, expect, it } from "vitest";
import { BACKLOG_LABEL_SEED } from "../../../domain/backlog/labels.js";
import type { ReportedVisit } from "../../../domain/loops/credit-failure.js";
import type { LoopPause } from "../../../domain/loops/loop-pause.js";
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
