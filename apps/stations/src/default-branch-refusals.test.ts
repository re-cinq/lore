import { describe, expect, it } from "vitest";
import type {
  PullDraft,
  PullRef,
} from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { openSpecPrHandle } from "./planning/open-spec-pr/station.js";
import { openLoopPrHandle } from "./implementation-loop/open-pr/station.js";
import { openOnboardPrHandle } from "./onboard/open-pr/station.js";
import { openUpkeepPrHandle } from "./spec-upkeep/open-pr/station.js";

const REPO = "acme/develop-repo";
const BRANCH = "lore/some-branch";
const UPSTREAM_DOWN = "GitHub repos.get: 502 Bad Gateway";
const RUN_COORDINATES = {
  runId: "run-1",
  lineId: "line-1",
  nodeId: "node-1",
};

type StationTools = Parameters<ReturnType<typeof openSpecPrHandle>>[1];

const TOOLS: StationTools = {
  read: () => Promise.resolve(Buffer.from("{}")),
  produce: () => Promise.resolve(),
  modelCall: () => Promise.resolve(),
  start: () => Promise.reject(new Error("unexpected start")),
  signal: new AbortController().signal,
};

const failingDefaultBranch = () => Promise.reject(new Error(UPSTREAM_DOWN));

describe("a station that cannot read the repository's default branch opens no pull request", () => {
  it("open-spec-pr reports failed and opens nothing when the default branch lookup errors", async () => {
    const { opened, pulls } = recordingPulls();
    const handle = openSpecPrHandle({
      project: () =>
        Promise.resolve({
          repo: { defaultBranch: failingDefaultBranch },
          pulls,
        }),
    });

    const report = await handle(brief(), TOOLS);

    expect({ outcome: report.outcome, opened }).toEqual({
      outcome: "failed",
      opened: [],
    });
  });

  it("loop-open-pr reports failed, opens nothing and records no pull request when the default branch lookup errors", async () => {
    const { opened, pulls } = recordingPulls();
    const recorded: unknown[] = [];
    const handle = openLoopPrHandle({
      pulls: () => Promise.resolve(pulls),
      defaultBranch: failingDefaultBranch,
      template: () => Promise.resolve(null),
      recordPr: (_taskId, pr) => {
        recorded.push(pr);

        return Promise.resolve();
      },
    });

    const report = await handle(brief(), TOOLS);

    expect({ outcome: report.outcome, opened, recorded }).toEqual({
      outcome: "failed",
      opened: [],
      recorded: [],
    });
  });

  it("onboard-open-pr reports failed, opens nothing and marks nothing onboarded when the default branch lookup errors", async () => {
    const { opened, pulls } = recordingPulls();
    const writes: string[] = [];
    const handle = openOnboardPrHandle({
      pulls: () => Promise.resolve(pulls),
      defaultBranch: failingDefaultBranch,
      recordOnboardingPr: (repo) => {
        writes.push(`pr:${repo}`);

        return Promise.resolve();
      },
      markOnboarded: (repo) => {
        writes.push(`onboarded:${repo}`);

        return Promise.resolve();
      },
    });

    const report = await handle(brief(), TOOLS);

    expect({ outcome: report.outcome, opened, writes }).toEqual({
      outcome: "failed",
      opened: [],
      writes: [],
    });
  });

  it("spec-upkeep-open-pr reports failed and opens nothing when the default branch lookup errors", async () => {
    const { opened, pulls } = recordingPulls();
    const handle = openUpkeepPrHandle({
      pulls: () => Promise.resolve(pulls),
      defaultBranch: failingDefaultBranch,
    });

    const report = await handle(brief(), TOOLS);

    expect({ outcome: report.outcome, opened }).toEqual({
      outcome: "failed",
      opened: [],
    });
  });
});

function brief(needs: Record<string, string> = {}) {
  return {
    visitId: "visit-open",
    ...RUN_COORDINATES,
    iteration: 1,
    needs: {
      target: `https://github.com/${REPO}@${BRANCH}`,
      task_id: "task-1",
      ...needs,
    },
  };
}

function recordingPulls() {
  const opened: PullDraft[] = [];

  return {
    opened,
    pulls: {
      list: () => Promise.resolve([] as PullRef[]),
      open: (_branch: string, pr: PullDraft) => {
        opened.push(pr);

        return Promise.resolve(pullRef());
      },
      update: () => Promise.resolve(),
    },
  };
}

function pullRef(): PullRef {
  return {
    repo: REPO,
    number: 7,
    title: "t",
    branch: BRANCH,
    state: "open",
    labels: [],
    url: `https://github.com/${REPO}/pull/7`,
  };
}
