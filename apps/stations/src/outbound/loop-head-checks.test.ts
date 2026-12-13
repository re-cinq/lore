import { describe, expect, it } from "vitest";
import { headReady, type HeadFacts } from "./loop-head-checks.js";

const green: HeadFacts = {
  ci: "success",
  hasCiHistory: true,
  review: "approved",
  peopleWaiting: 0,
};

describe("headReady", () => {
  it("is ready on a green build, with Lore's review approving or silent and no person waiting", () => {
    expect([headReady(green), headReady({ ...green, review: "none" })]).toEqual(
      [true, true],
    );
  });

  it("is ready with no checks of the repository's own when its default branch never had any", () => {
    expect(headReady({ ...green, ci: "none", hasCiHistory: false })).toBe(true);
  });

  it("is not ready while checks are pending, red or yet to start on a repository that runs them", () => {
    expect(
      (["pending", "failure", "none"] as const).map((ci) =>
        headReady({ ...green, ci }),
      ),
    ).toEqual([false, false, false]);
  });

  it("is not ready while Lore's review asks for changes, or a person's thread or review waits on the loop", () => {
    expect([
      headReady({ ...green, review: "changes_requested" }),
      headReady({ ...green, peopleWaiting: 1 }),
    ]).toEqual([false, false]);
  });
});
