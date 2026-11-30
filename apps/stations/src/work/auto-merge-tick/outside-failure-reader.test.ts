import { describe, expect, it } from "vitest";
import {
  NEEDS_ADMINISTRATION_READ,
  type ApproveVisit,
} from "@re-cinq/lore-shared/loops/merge-outside-failure.js";
import { outsideFailureReader } from "./outside-failure-reader.js";

const NEEDS_CODE_OWNER = "needs a code owner";

const refused = (reason: string, iteration = 1): ApproveVisit => ({
  iteration,
  report: {
    outcome: "failed",
    produced: { merge_blocked: reason },
    error: reason,
  },
});

describe("outsideFailureReader", () => {
  const RUN = { id: "run-1", finishedAt: "2026-11-30T10:05:00.000Z" };

  it("reads a settled run's approve visits once however often it is asked", async () => {
    const reads: unknown[] = [];
    const failedOutside = outsideFailureReader(async (query) => {
      reads.push(query);

      return [refused(NEEDS_ADMINISTRATION_READ)];
    });

    expect({
      answers: [await failedOutside(RUN), await failedOutside(RUN)],
      reads,
    }).toEqual({
      answers: [true, true],
      reads: [{ run: "run-1", node: "approve" }],
    });
  });

  it("reads again a run that settled a second time after a station was run again", async () => {
    const answers = [
      [refused(NEEDS_ADMINISTRATION_READ)],
      [refused(NEEDS_CODE_OWNER, 2), refused(NEEDS_ADMINISTRATION_READ)],
    ];
    const failedOutside = outsideFailureReader(
      async () => answers.shift() ?? [],
    );

    expect([
      await failedOutside(RUN),
      await failedOutside({ ...RUN, finishedAt: "2026-11-30T11:00:00.000Z" }),
    ]).toEqual([true, false]);
  });

  it("forgets what it read once it holds 2 runs, so it never grows past its limit", async () => {
    const reads: string[] = [];
    const failedOutside = outsideFailureReader(async ({ run }) => {
      reads.push(run);

      return [];
    }, 2);

    for (const id of ["a", "b", "c", "a"]) {
      await failedOutside({ ...RUN, id });
    }

    expect(reads).toEqual(["a", "b", "c", "a"]);
  });

  it("asks again after a read that failed", async () => {
    let calls = 0;
    const failedOutside = outsideFailureReader(async () => {
      calls += 1;

      return calls === 1
        ? Promise.reject(new Error("floor unreachable"))
        : [refused(NEEDS_ADMINISTRATION_READ)];
    });

    expect([
      await failedOutside(RUN).catch((error: Error) => error.message),
      await failedOutside(RUN),
    ]).toEqual(["floor unreachable", true]);
  });
});
