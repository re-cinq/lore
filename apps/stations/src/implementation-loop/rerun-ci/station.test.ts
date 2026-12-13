import { describe, expect, it } from "vitest";
import type { Tools } from "@re-cinq/floor-station";
import { rerunCiHandle } from "./station.js";
import { runCoordinates } from "../../test-helpers/brief.fixtures.js";

const TOOLS: Tools = {
  read: () => Promise.resolve(Buffer.from("")),
  produce: () => Promise.resolve(),
  modelCall: () => Promise.resolve(),
  start: () => Promise.reject(new Error("unexpected start")),
  signal: new AbortController().signal,
};

const BRANCH = "lore/implementation-loop/issue-77";

function brief() {
  return {
    visitId: "visit-rerun-ci",
    ...runCoordinates,
    iteration: 1,
    needs: { target: `https://github.com/re-cinq/lore-security@${BRANCH}` },
  };
}

describe("loop-rerun-ci", () => {
  it("re-runs run 501 once for its two failed jobs on their first attempt and reports rerun", async () => {
    const reruns: [string, number][] = [];
    const handle = rerunCiHandle({
      failedJobs: () => Promise.resolve([{ jobId: 77 }, { jobId: 78 }]),
      jobRun: () => Promise.resolve({ runId: 501, runAttempt: 1 }),
      rerunFailedJobs: (repo, runId) => {
        reruns.push([repo, runId]);

        return Promise.resolve();
      },
    });

    expect({ report: await handle(brief(), TOOLS), reruns }).toEqual({
      report: { outcome: "rerun" },
      reruns: [["re-cinq/lore-security", 501]],
    });
  });
  it("sends job 77, already on its second attempt, and a check no GitHub Actions job runs, to the fix as changes_requested without re-running anything", async () => {
    const reruns: number[] = [];
    const rerunsOf = (jobs: { jobId: number | null }[], runAttempt: number) =>
      rerunCiHandle({
        failedJobs: () => Promise.resolve(jobs),
        jobRun: () => Promise.resolve({ runId: 501, runAttempt }),
        rerunFailedJobs: (_repo, runId) => {
          reruns.push(runId);

          return Promise.resolve();
        },
      })(brief(), TOOLS);

    expect({
      rerunAlready: await rerunsOf([{ jobId: 77 }], 2),
      otherApp: await rerunsOf([{ jobId: 77 }, { jobId: null }], 1),
      reruns,
    }).toEqual({
      rerunAlready: { outcome: "changes_requested" },
      otherApp: { outcome: "changes_requested" },
      reruns: [],
    });
  });
});
