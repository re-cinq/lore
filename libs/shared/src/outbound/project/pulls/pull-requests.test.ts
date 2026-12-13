import { describe, it, expect } from "vitest";
import { PullRequests } from "./pull-requests.js";
import type {
  PullRequestsPort,
  PullRef,
  MergeMethod,
} from "./pull-requests-port.js";

interface RecordedWrites {
  resolutions?: string[];
  updates?: Array<{
    repo: string;
    number: number;
    fields: { title?: string; body?: string };
  }>;
  readied?: Array<{ repo: string; number: number }>;
  closed?: Array<{ repo: string; number: number }>;
}

function fakePulls(
  pulls: PullRef[],
  merged: Array<{ number: number; method?: MergeMethod }>,
  {
    resolutions = [],
    updates = [],
    readied = [],
    closed = [],
  }: RecordedWrites = {},
): PullRequestsPort {
  return {
    list: async (repo) => pulls.filter((p) => p.repo === repo),
    listMergedSince: async (repo, since) =>
      pulls.filter((p) => p.repo === repo && (p.mergedAt ?? "") >= since),
    listByHead: async (repo, branch) =>
      pulls.filter((p) => p.repo === repo && p.branch === branch),
    get: async (repo, number) =>
      pulls.find((p) => p.repo === repo && p.number === number) ?? null,
    comment: async () => {},
    updateIssueComment: async () => {},
    update: async (repo, number, fields) => {
      updates.push({ repo, number, fields });

      return pulls.find(
        (p) => p.repo === repo && p.number === number,
      ) as PullRef;
    },
    markReady: async (repo, number) => {
      readied.push({ repo, number });
    },
    close: async (repo, number) => {
      closed.push({ repo, number });
    },
    createReview: async () => {},
    replyToReviewComment: async () => {},
    review: async () => {},
    addLabel: async () => {},
    enablePullRequestAutoMerge: async () => {},
    // eslint-disable-next-line re-lint/no-negative-names
    disablePullRequestAutoMerge: async () => {},
    getBranchRule: async () => ({
      requiredApprovals: 0,
      codeOwnersReview: false,
      requiredChecks: [],
    }),
    getMergeability: async () => ({ mergeable: null, state: "unknown" }),
    netChange: async () => null,
    updateBranch: async () => ({ updated: false, reason: "fake" }),
    merge: async (_repo, number, method) => {
      merged.push({ number, method });
    },
    open: async (repo, branch, { title }) => ({
      repo,
      number: 100,
      title,
      branch,
      state: "open",
      labels: [],
      url: "https://gh/pr/100",
    }),
    getDiff: async (_repo, number) => `diff for #${number}`,
    listReviews: async () => [
      {
        id: 1,
        state: "APPROVED",
        body: "lgtm",
        user: "bot",
        submitted_at: "t",
      },
    ],
    listComments: async () => [],
    listReviewThreads: async (_repo, number) => [
      {
        id: `PRRT_${number}`,
        isResolved: false,
        isOutdated: false,
        comments: [{ databaseId: 900 }],
      },
    ],
    resolveReviewThread: async (threadId) => {
      resolutions.push(threadId);
    },
    listIssueComments: async () => [],
    listCommits: async () => [{ sha: "abc", message: "feat", date: "t" }],
    isMerged: async (_repo, number) => number === 7,
    isClosed: async () => false,
    getStats: async () => ({
      files_changed: 1,
      additions: 2,
      deletions: 0,
      comments: 0,
      merged_at: null,
      created_at: "t",
    }),
    changedFileCount: async () => 1,
    ciConclusion: async () => "none" as const,
    listFiles: async () => [],
    getChangedFiles: async () => [],
    listFileChanges: async () => [],
    listChecks: async () => [],
    failedJob: async () => null,
    listBranchCommits: async () => [],
    jobLog: async () => null,
    checksOf: async () => ({ checkRuns: [], statuses: [] }),
    jobRun: async () => ({ runId: 0, runAttempt: 1 }),
    rerunFailedJobs: async () => {},
  };
}

describe("PullRequests", () => {
  it("lists only the repo's pull requests", async () => {
    const pulls: PullRef[] = [
      {
        repo: "re-cinq/lore",
        number: 7,
        title: "feat",
        branch: "f",
        state: "open",
        labels: [],
        url: "u7",
      },
      {
        repo: "other/repo",
        number: 8,
        title: "x",
        branch: "g",
        state: "open",
        labels: [],
        url: "u8",
      },
    ];
    const facade = new PullRequests("re-cinq/lore", fakePulls(pulls, []));

    expect(await facade.list()).toEqual([
      {
        repo: "re-cinq/lore",
        number: 7,
        title: "feat",
        branch: "f",
        state: "open",
        labels: [],
        url: "u7",
      },
    ]);
  });

  it("merges by number with the requested method bound to the repo", async () => {
    const merged: Array<{ number: number; method?: MergeMethod }> = [];
    const facade = new PullRequests("re-cinq/lore", fakePulls([], merged));

    await facade.merge(7, "squash");

    expect(merged).toEqual([{ number: 7, method: "squash" }]);
  });

  it("exposes PR reads bound to the repo and number", async () => {
    const facade = new PullRequests("re-cinq/lore", fakePulls([], []));

    expect(await facade.getDiff(3)).toBe("diff for #3");
    expect(await facade.listReviews(3)).toEqual([
      {
        id: 1,
        state: "APPROVED",
        body: "lgtm",
        user: "bot",
        submitted_at: "t",
      },
    ]);
    expect(await facade.isMerged(7)).toBe(true);
    expect(await facade.isMerged(3)).toBe(false);
  });
});

describe("PullRequests review threads", () => {
  it("delegates listReviewThreads repo-bound and resolveReviewThread by node id", async () => {
    const resolutions: string[] = [];
    const pr = new PullRequests(
      "re-cinq/lore",
      fakePulls([], [], { resolutions }),
    );

    expect(await pr.listReviewThreads(7)).toEqual([
      {
        id: "PRRT_7",
        isResolved: false,
        isOutdated: false,
        comments: [{ databaseId: 900 }],
      },
    ]);

    await pr.resolveReviewThread("PRRT_7");

    expect(resolutions).toEqual(["PRRT_7"]);
  });

  it("delegates update and markReady with the repo it was bound to", async () => {
    const updates: Array<{
      repo: string;
      number: number;
      fields: { title?: string; body?: string };
    }> = [];
    const readied: Array<{ repo: string; number: number }> = [];
    const pr = new PullRequests(
      "re-cinq/lore",
      fakePulls([], [], { updates, readied }),
    );

    await pr.update(7, { body: "rewritten" });
    await pr.markReady(7);

    expect(updates).toEqual([
      { repo: "re-cinq/lore", number: 7, fields: { body: "rewritten" } },
    ]);
    expect(readied).toEqual([{ repo: "re-cinq/lore", number: 7 }]);
  });

  it("arms auto-merge on node id PR_kw_7 with squash and reads main's branch rule bound to the repo", async () => {
    const armed: Array<{ prId: string; method?: MergeMethod }> = [];
    const ruleReads: Array<{ repo: string; branch: string }> = [];
    const port: PullRequestsPort = {
      ...fakePulls([], []),
      enablePullRequestAutoMerge: async (prId, method) => {
        armed.push({ prId, method });
      },
      getBranchRule: async (repo, branch) => {
        ruleReads.push({ repo, branch });

        return {
          requiredApprovals: 1,
          codeOwnersReview: false,
          requiredChecks: [],
        };
      },
    };
    const facade = new PullRequests("re-cinq/lore", port);

    await facade.enableAutoMerge("PR_kw_7", "squash");

    expect({
      armed,
      rule: await facade.getBranchRule("main"),
      ruleReads,
    }).toEqual({
      armed: [{ prId: "PR_kw_7", method: "squash" }],
      rule: {
        requiredApprovals: 1,
        codeOwnersReview: false,
        requiredChecks: [],
      },
      ruleReads: [{ repo: "re-cinq/lore", branch: "main" }],
    });
  });

  it("disarms auto-merge on node id PR_kw_7", async () => {
    const disarmed: string[] = [];
    const port = fakePulls([], []);

    port.disablePullRequestAutoMerge = async (prId) => {
      disarmed.push(prId);
    };
    const facade = new PullRequests("re-cinq/lore", port);

    await facade.cancelAutoMerge("PR_kw_7");

    expect(disarmed).toEqual(["PR_kw_7"]);
  });

  it("delegates close with the repo it was bound to", async () => {
    const closed: Array<{ repo: string; number: number }> = [];
    const pr = new PullRequests("re-cinq/lore", fakePulls([], [], { closed }));

    await pr.close(7);

    expect(closed).toEqual([{ repo: "re-cinq/lore", number: 7 }]);
  });
});

describe("PullRequests merge state", () => {
  it("reads PR 7's mergeability on re-cinq/lore as behind", async () => {
    const port: PullRequestsPort = {
      ...fakePulls([], []),
      getMergeability: async (repo, number) => ({
        mergeable: true,
        state: `${repo}#${number} behind`,
      }),
    };

    expect(
      await new PullRequests("re-cinq/lore", port).getMergeability(7),
    ).toEqual({ mergeable: true, state: "re-cinq/lore#7 behind" });
  });
});

describe("PullRequests failedJob", () => {
  it("reads a failed Actions job through the repo it was bound to", async () => {
    const asked: Array<{ repo: string; jobId: number }> = [];
    const port: PullRequestsPort = {
      ...fakePulls([], []),
      failedJob: async (repo, jobId) => {
        asked.push({ repo, jobId });

        return {
          annotations: [],
          steps: ["Lint (--max-warnings 0)"],
          tail: ["6:1  error"],
        };
      },
    };

    expect(
      await new PullRequests("re-cinq/bowman-ui", port).failedJob(102930584180),
    ).toEqual({
      annotations: [],
      steps: ["Lint (--max-warnings 0)"],
      tail: ["6:1  error"],
    });
    expect(asked).toEqual([{ repo: "re-cinq/bowman-ui", jobId: 102930584180 }]);
  });
});

describe("PullRequests branch reads", () => {
  it("reads a branch's commits and a job's log through the repo it was bound to", async () => {
    const asked: string[] = [];
    const port: PullRequestsPort = {
      ...fakePulls([], []),
      listBranchCommits: async (repo, branch, limit) => {
        asked.push(`${repo} ${branch} ${limit}`);

        return [{ sha: "abc", message: "feat", date: "t" }];
      },
      jobLog: async (repo, jobId) => {
        asked.push(`${repo} ${jobId}`);

        return "log";
      },
    };
    const pulls = new PullRequests("re-cinq/lore", port);

    expect({
      commits: await pulls.listBranchCommits("topic", 30),
      log: await pulls.jobLog(7),
      asked,
    }).toEqual({
      commits: [{ sha: "abc", message: "feat", date: "t" }],
      log: "log",
      asked: ["re-cinq/lore topic 30", "re-cinq/lore 7"],
    });
  });
});

describe("PullRequests by head", () => {
  it("lists the pull requests of branch sync/public-main on re-cinq/lore only", async () => {
    const pullOn = (repo: string, number: number, branch: string): PullRef => ({
      repo,
      number,
      title: "t",
      branch,
      state: "merged",
      labels: [],
      url: `u${number}`,
    });
    const facade = new PullRequests(
      "re-cinq/lore",
      fakePulls(
        [
          pullOn("re-cinq/lore", 9, "sync/public-main"),
          pullOn("re-cinq/lore", 10, "other"),
          pullOn("other/repo", 11, "sync/public-main"),
        ],
        [],
      ),
    );

    expect(
      (await facade.listByHead("sync/public-main")).map((pr) => pr.number),
    ).toEqual([9]);
  });
});

describe("PullRequests checksOf", () => {
  it("passes the ref through to the port with the repo and answers its check runs and statuses", async () => {
    const asked: string[] = [];
    const facade = new PullRequests("re-cinq/lore", {
      ...fakePulls([], []),
      checksOf: async (repo: string, ref: string) => {
        asked.push(`${repo} ${ref}`);

        return {
          checkRuns: [
            {
              id: 11,
              name: "build",
              status: "completed",
              conclusion: "success",
              app: "github-actions",
            },
          ],
          statuses: [],
        };
      },
    });

    expect({ checks: await facade.checksOf("abc"), asked }).toEqual({
      checks: {
        checkRuns: [
          {
            id: 11,
            name: "build",
            status: "completed",
            conclusion: "success",
            app: "github-actions",
          },
        ],
        statuses: [],
      },
      asked: ["re-cinq/lore abc"],
    });
  });
});

describe("PullRequests edit", () => {
  it("passes title, base and state to the port with the repo and answers the updated pull", async () => {
    const asked: unknown[] = [];
    const updated = {
      repo: "re-cinq/lore",
      number: 7,
      title: "New title",
      branch: "feat/x",
      state: "closed" as const,
      labels: [],
      url: "https://gh/pr/7",
    };
    const port = {
      ...fakePulls([], []),
      update: async (repo: string, number: number, edit: unknown) => {
        asked.push({ repo, number, edit });

        return updated;
      },
    } as never as PullRequestsPort;
    const edit = { title: "New title", base: "main", state: "closed" as const };

    expect({
      pull: await new PullRequests("re-cinq/lore", port).update(7, edit),
      asked,
    }).toEqual({
      pull: updated,
      asked: [{ repo: "re-cinq/lore", number: 7, edit }],
    });
  });
});
