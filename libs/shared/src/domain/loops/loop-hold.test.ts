import { describe, expect, it } from "vitest";
import { loopHold } from "./loop-hold.js";

describe("loopHold", () => {
  it("holds the implementation loop as not_onboarded when it is on and the onboarding pull request has not merged", () => {
    expect(
      loopHold(
        "implementation",
        { implementation_loop: { enabled: true } },
        { onboarded: false },
      ),
    ).toEqual({
      guard: "not_onboarded",
      sentence:
        "On, but nothing starts: the repository's onboarding pull request has not merged",
    });
  });

  it("holds the implementation loop as loop_paused with the pause reason when model credit ran out, before not_onboarded", () => {
    const settings = {
      implementation_loop: { enabled: true },
      loop_pauses: {
        implementation: {
          reason: "model credit ran out",
          run_id: "r1",
          at: "2026-11-27T10:00:00Z",
          until: null,
        },
      },
    };

    expect(loopHold("implementation", settings, { onboarded: false })).toEqual({
      guard: "loop_paused",
      sentence: "On, but paused: model credit ran out",
    });
  });

  it("holds the implementation loop as loop_off when it is switched off, even with a pause stored", () => {
    const settings = {
      implementation_loop: { enabled: false },
      loop_pauses: {
        implementation: {
          reason: "model credit ran out",
          run_id: "r1",
          at: "2026-11-27T10:00:00Z",
          until: null,
        },
      },
    };

    expect(loopHold("implementation", settings, { onboarded: true })).toEqual({
      guard: "loop_off",
      sentence: "Off: switch it on to start work",
    });
  });

  it("does not hold the review loop when it is on and the onboarding pull request has not merged, since only the implementation loop waits for onboarding", () => {
    expect(
      loopHold("review", { auto_review: true }, { onboarded: false }),
    ).toBeNull();
  });
});
