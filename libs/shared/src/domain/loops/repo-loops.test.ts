import { describe, expect, it } from "vitest";
import { repoLoops } from "./repo-loops.js";

describe("repoLoops", () => {
  it("answers the implementation loop held as not_onboarded with the onboarding pull request when it is on and that pull request has not merged", () => {
    const loops = repoLoops(
      { implementation_loop: { enabled: true } },
      {
        onboarded: false,
        onboardingPrUrl: "https://github.com/re-cinq/lore/pull/12",
      },
    );

    expect(loops.find((loop) => loop.key === "implementation")).toMatchObject({
      key: "implementation",
      enabled: true,
      held: {
        guard: "not_onboarded",
        sentence:
          "On, but nothing starts: the repository's onboarding pull request has not merged",
        onboarding_pr_url: "https://github.com/re-cinq/lore/pull/12",
      },
    });
  });

  it("answers held as null for the implementation loop when it is on and the repository is onboarded", () => {
    const loops = repoLoops(
      { implementation_loop: { enabled: true } },
      { onboarded: true, onboardingPrUrl: null },
    );

    expect(loops.find((loop) => loop.key === "implementation")).toMatchObject({
      key: "implementation",
      enabled: true,
      held: null,
    });
  });

  it("answers the implementation loop held as loop_paused with its reason when model credit ran out", () => {
    const loops = repoLoops(
      {
        implementation_loop: { enabled: true },
        loop_pauses: {
          implementation: {
            reason: "model credit ran out",
            run_id: "r1",
            at: "2026-11-27T10:00:00Z",
            until: null,
          },
        },
      },
      { onboarded: true, onboardingPrUrl: null },
    );

    expect(loops.find((loop) => loop.key === "implementation")).toMatchObject({
      held: {
        guard: "loop_paused",
        sentence: "On, but paused: model credit ran out",
        onboarding_pr_url: null,
      },
    });
  });
});
