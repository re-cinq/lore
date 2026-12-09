import { describe, expect, it } from "vitest";
import type { Tools } from "@re-cinq/floor-station";
import { runCoordinates } from "../test-helpers/brief.fixtures.js";
import { RENAMED_ON_GITHUB, STARTER_PASSES } from "./starter-check.fixtures.js";
import { checkedOpenOnboardPrHandle } from "./open-pr/station.js";
import { checkedRequestReviewHandle } from "./request-review/station.js";
import { checkedStartIngestHandle } from "./start-ingest/station.js";
import type { StarterCheck } from "./starter-check.js";

const TOOLS = {} as Tools;

const LOST_WRITE =
  "the person who started this onboarding (GitHub id 1004) no longer has write on acme/app: GitHub answers read";

const REFUSES: StarterCheck = () =>
  Promise.resolve({ ok: false, reason: LOST_WRITE });

function briefWith(needs: Record<string, string>) {
  return { visitId: "visit-1", ...runCoordinates, iteration: 1, needs };
}

const TARGET_BRIEF = briefWith({
  target: "https://github.com/acme/app@lore/onboard/1234abcd",
  task_id: "task-1",
});

function openPrScene() {
  const writes: string[] = [];
  const deps = {
    pulls: () => {
      writes.push("pulls");

      return Promise.reject(new Error("no commits between main and branch"));
    },
    defaultBranch: () => Promise.resolve("main"),
    recordOnboardingPr: () => {
      writes.push("record");

      return Promise.resolve();
    },
    markOnboarded: () => {
      writes.push("mark-onboarded");

      return Promise.resolve();
    },
  };

  return { deps, writes };
}

describe("the starter check of the onboard stations that write as the App", () => {
  it("opens no pull request, records none and marks nothing onboarded when the starter lost write between enrol and open-pr", async () => {
    const { deps, writes } = openPrScene();
    const report = await checkedOpenOnboardPrHandle(deps, REFUSES)(
      TARGET_BRIEF,
      TOOLS,
    );

    expect({ report, writes }).toEqual({
      report: { outcome: "failed", error: LOST_WRITE },
      writes: [],
    });
  });

  it("lets open-pr run for a starter the check passes, on the run's repository", async () => {
    const { deps, writes } = openPrScene();
    const checked: unknown[] = [];
    const report = await checkedOpenOnboardPrHandle(deps, (run) => {
      checked.push(run);

      return STARTER_PASSES.check(run);
    })(TARGET_BRIEF, TOOLS);

    expect({ outcome: report.outcome, writes, checked }).toEqual({
      outcome: "changes_requested",
      writes: ["pulls", "mark-onboarded"],
      checked: [{ repo: "acme/app", runId: "run-1" }],
    });
  });

  it("dispatches no first ingest when the starter check refuses the run at start-ingest", async () => {
    let started = 0;
    const report = await checkedStartIngestHandle(
      {
        startIngest: () => {
          started += 1;

          return Promise.resolve({ started: [], gaps: [] });
        },
      },
      REFUSES,
    )(TARGET_BRIEF, TOOLS);

    expect({ report, started }).toEqual({
      report: { outcome: "failed", error: LOST_WRITE },
      started: 0,
    });
  });

  it("asks for no review when the starter check refuses the run at request-review, checking the repository of the pull request", async () => {
    let asked = 0;
    const checked: unknown[] = [];
    const report = await checkedRequestReviewHandle(
      {
        startReview: () => {
          asked += 1;

          return Promise.resolve(null);
        },
      },
      (run) => {
        checked.push(run);

        return REFUSES(run);
      },
    )(briefWith({ pr_url: "https://github.com/acme/app/pull/7" }), TOOLS);

    expect({ report, asked, checked }).toEqual({
      report: { outcome: "failed", error: LOST_WRITE },
      asked: 0,
      checked: [{ repo: "acme/app", runId: "run-1" }],
    });
  });

  it("opens the pull request on acme/renamed-app, the name GitHub gives the repository now, and records it on acme/app, the name the run and the row hold", async () => {
    const used: string[] = [];
    const report = await checkedOpenOnboardPrHandle(
      {
        pulls: (repo) => {
          used.push(`pulls of ${repo}`);

          return Promise.resolve({
            list: () => Promise.resolve([]),
            open: (branch, draft) =>
              Promise.resolve({
                number: 7,
                url: `https://github.com/${repo}/pull/7`,
                branch,
                title: draft.title,
              } as never),
          });
        },
        defaultBranch: (repo) => {
          used.push(`default branch of ${repo}`);

          return Promise.resolve("main");
        },
        recordOnboardingPr: (repo, url) => {
          used.push(`recorded ${url} on ${repo}`);

          return Promise.resolve();
        },
        markOnboarded: (repo) => {
          used.push(`marked ${repo}`);

          return Promise.resolve();
        },
      },
      RENAMED_ON_GITHUB,
    )(TARGET_BRIEF, TOOLS);

    expect({ outcome: report.outcome, used }).toEqual({
      outcome: "success",
      used: [
        "pulls of acme/renamed-app",
        "default branch of acme/renamed-app",
        "recorded https://github.com/acme/renamed-app/pull/7 on acme/app",
      ],
    });
  });

  it("marks acme/app onboarded, on the name the row holds, when the branch of acme/renamed-app holds nothing to open", async () => {
    const { deps, writes } = openPrScene();
    const marked: string[] = [];

    await checkedOpenOnboardPrHandle(
      {
        ...deps,
        markOnboarded: (repo) => {
          marked.push(repo);

          return Promise.resolve();
        },
      },
      RENAMED_ON_GITHUB,
    )(TARGET_BRIEF, TOOLS);

    expect({ marked, writes }).toEqual({
      marked: ["acme/app"],
      writes: ["pulls"],
    });
  });

  it("starts the first ingest on acme/renamed-app, the name GitHub gives the repository now, for the task and the row of acme/app", async () => {
    const targets: unknown[] = [];

    await checkedStartIngestHandle(
      {
        startIngest: (target) => {
          targets.push(target);

          return Promise.resolve({ started: [], gaps: [] });
        },
      },
      RENAMED_ON_GITHUB,
    )(TARGET_BRIEF, TOOLS);

    expect(targets).toEqual([
      { repo: "acme/app", githubRepo: "acme/renamed-app", taskId: "task-1" },
    ]);
  });

  it("asks for the review on acme/renamed-app, the name GitHub gives now for the repository of the pull request", async () => {
    const asked: unknown[] = [];

    await checkedRequestReviewHandle(
      {
        startReview: (input) => {
          asked.push([input.repo, input.prNumber]);

          return Promise.resolve(null);
        },
      },
      RENAMED_ON_GITHUB,
    )(briefWith({ pr_url: "https://github.com/acme/app/pull/7" }), TOOLS);

    expect(asked).toEqual([["acme/renamed-app", 7]]);
  });

  it("checks request-review on acme/app, the name the run was started on, and starts the review's run on it while GitHub is asked on acme/renamed-app", async () => {
    const checked: unknown[] = [];
    const asked: unknown[] = [];

    await checkedRequestReviewHandle(
      {
        startReview: (input, storedAs) => {
          asked.push([input.repo, input.prNumber, storedAs]);

          return Promise.resolve(null);
        },
      },
      (run) => {
        checked.push(run.repo);

        return RENAMED_ON_GITHUB(run);
      },
    )(
      briefWith({
        target: "https://github.com/acme/app@lore/onboard/1234abcd",
        pr_url: "https://github.com/acme/renamed-app/pull/7",
      }),
      TOOLS,
    );

    expect({ checked, asked }).toEqual({
      checked: ["acme/app"],
      asked: [["acme/renamed-app", 7, "acme/app"]],
    });
  });

  it("fails request-review and asks for no review when the pull request's URL cannot be read", async () => {
    let asked = 0;
    const report = await checkedRequestReviewHandle(
      {
        startReview: () => {
          asked += 1;

          return Promise.resolve(null);
        },
      },
      STARTER_PASSES.check,
    )(briefWith({ pr_url: "not a url" }), TOOLS);

    expect({ outcome: report.outcome, asked }).toEqual({
      outcome: "failed",
      asked: 0,
    });
  });
});
