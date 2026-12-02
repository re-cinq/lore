import { describe, expect, it, vi } from "vitest";
import type { LoopPause } from "@re-cinq/lore-shared/loops/loop-pause.js";
import { loopPause } from "@re-cinq/lore-shared/loops/loop-pause.js";
import { Loops } from "@re-cinq/lore-shared/project/loops/loops.js";
import { InMemorySettings } from "@re-cinq/lore-shared/project/settings/settings-memory.js";

const settings = new InMemorySettings([
  { full_name: "re-cinq/lore", settings: { spec_tickets: { enabled: true } } },
]);

vi.mock("../../outbound/project-boot.js", () => ({
  projectFor: async (repo: string) => ({
    loops: new Loops(repo, {
      settings,
      runs: {
        visits: () => Promise.reject(new Error("no visits are read")),
        retryStation: () => Promise.reject(new Error("no station is run")),
      },
      issues: {
        createLabels: () => Promise.reject(new Error("no label is made")),
      },
    }),
  }),
}));

const { creditPauseDeps } = await import("./station.js");

const PAUSE: LoopPause = {
  reason: "model credit exhausted",
  run_id: "run-7",
  at: "2026-12-02T10:00:00.000Z",
  until: null,
};

describe("the run-settled station's credit pause", () => {
  it("pauses re-cinq/lore's tickets loop on run-7 through the repository's loops", async () => {
    await creditPauseDeps.pauseLoop("re-cinq/lore", "tickets", PAUSE);

    expect(
      loopPause("tickets", await settings.rawSettings("re-cinq/lore")),
    ).toEqual(PAUSE);
  });
});
