import { describe, expect, it } from "vitest";
import {
  failedOutsidePull,
  LOOP_OFF,
  NEEDS_ADMINISTRATION_READ,
  type ApproveVisit,
} from "./merge-outside-failure.js";

const NEEDS_CODE_OWNER =
  "needs a code owner: it changes a path CODEOWNERS assigns";
const NEEDS_REVIEWER = "needs the lore-reviewer App";
const BLOCKED_BY_DEPENDENCY = "a dependency PR has not merged yet";

const refused = (reason: string, iteration = 1): ApproveVisit => ({
  iteration,
  report: {
    outcome: "failed",
    produced: { merge_blocked: reason },
    error: reason,
  },
});

describe("failedOutsidePull", () => {
  it("counts an approval refused for the App's missing Administration read, and one refused because the loop was switched off", () => {
    expect(
      [NEEDS_ADMINISTRATION_READ, LOOP_OFF].map((reason) =>
        failedOutsidePull([refused(reason)]),
      ),
    ).toEqual([true, true]);
  });

  it("counts an approve step that threw, such as GitHub answering 502, which reports an error and no refusal", () => {
    expect(
      failedOutsidePull([
        { iteration: 1, report: { outcome: "failed", error: "Bad Gateway" } },
      ]),
    ).toBe(true);
  });

  it("does not count a code-owner park, Lore's own pull request, a waiting dependency or a closed pull request", () => {
    expect(
      [
        NEEDS_CODE_OWNER,
        NEEDS_REVIEWER,
        BLOCKED_BY_DEPENDENCY,
        "the pull request is closed",
      ].map((reason) => failedOutsidePull([refused(reason)])),
    ).toEqual([false, false, false, false]);
  });

  it("does not count a run that armed the pull request, one that never reached approve, or one whose approve has not reported", () => {
    expect(
      [
        [{ iteration: 1, report: { outcome: "success" } }],
        [],
        [{ iteration: 1, report: null }],
      ].map((visits) => failedOutsidePull(visits)),
    ).toEqual([false, false, false]);
  });

  it("judges the last approve visit: one run again that parked on a code owner after an outside failure does not count", () => {
    expect(
      failedOutsidePull([
        refused(NEEDS_CODE_OWNER, 2),
        refused(NEEDS_ADMINISTRATION_READ, 1),
      ]),
    ).toBe(false);
  });
});
