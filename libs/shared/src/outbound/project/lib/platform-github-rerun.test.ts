import { describe, expect, it } from "vitest";
import type { Octokit } from "octokit";
import { jobRun, rerunFailedJobs } from "./platform-github-actions.js";

type Call = [route: string, params: Record<string, unknown>];

function github(answer: unknown) {
  const calls: Call[] = [];
  const request = async (route: string, params: Record<string, unknown>) => {
    calls.push([route, params]);

    return { data: answer };
  };

  return { ok: { request } as unknown as Octokit, calls };
}

describe("GitHub Actions re-run", () => {
  it("reads job 77's run 501 on its first attempt", async () => {
    const { ok, calls } = github({ run_id: 501, run_attempt: 1 });

    expect({
      result: await jobRun(ok, "re-cinq/lore-security", 77),
      calls,
    }).toEqual({
      result: { runId: 501, runAttempt: 1 },
      calls: [
        [
          "GET /repos/{owner}/{repo}/actions/jobs/{job_id}",
          { owner: "re-cinq", repo: "lore-security", job_id: 77 },
        ],
      ],
    });
  });

  it("asks GitHub to re-run the failed jobs of run 501", async () => {
    const { ok, calls } = github({});

    await rerunFailedJobs(ok, "re-cinq/lore-security", 501);

    expect(calls).toEqual([
      [
        "POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs",
        { owner: "re-cinq", repo: "lore-security", run_id: 501 },
      ],
    ]);
  });
});
