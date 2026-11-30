import { describe, it, expect } from "vitest";
import type { Brief, Tools } from "@re-cinq/floor-station";
import type { CheckRunInput } from "@re-cinq/lore-shared/project/lib/github-port.js";
import type { CreateReviewInput } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { postReviewHandle, type ReviewProject } from "./station.js";
import { runCoordinates } from "../../test-helpers/brief.fixtures.js";

const prUrl = "https://github.com/re-cinq/lore/pull/412";

const changesRequestedOutput = [
  "Looked at the diff.",
  "```REVIEW_FINDINGS",
  JSON.stringify({
    verdict: "changes_requested",
    findings: [
      { path: "src/a.ts", line: 12, label: "issue", subject: "null deref" },
      { path: "src/b.ts", line: 3, label: "nit", subject: "rename" },
    ],
  }),
  "```",
  "REVIEW_RESULT:CHANGES_REQUESTED:null deref",
].join("\n");

const brief = (needs: Record<string, string> = {}): Brief => ({
  visitId: "visit-9",
  ...runCoordinates,
  iteration: 1,
  needs: { pr_url: prUrl, ...needs },
});

const toolsReading = (output: string): Tools => ({
  read: async () => Buffer.from(output),
  produce: async () => undefined,
  modelCall: async () => undefined,
  start: () => Promise.reject(new Error("unexpected start")),
  signal: new AbortController().signal,
});

interface FakeOverrides {
  requiredApprovals?: number;
  author?: string;
}

function fakeProject(
  refusal?: string,
  model?: string,
  { requiredApprovals = 0, author = "gedaiu" }: FakeOverrides = {},
) {
  const reviews: CreateReviewInput[] = [];
  const reviewerReviews: CreateReviewInput[] = [];
  const comments: string[] = [];
  const checks: CheckRunInput[] = [];
  const repos: string[] = [];
  const ruleReads: string[] = [];
  const steps: string[] = [];
  const resolved: string[] = [];

  const project: ReviewProject = {
    pulls: {
      createReview: async (_number: number, input: CreateReviewInput) => {
        enforceTrue(refusal === undefined, Error, refusal ?? "");
        reviews.push(input);
        steps.push(`review:${input.event}`);
      },
      comment: async (_number: number, body: string) => {
        enforceTrue(refusal === undefined, Error, refusal ?? "");
        comments.push(body);
      },
      getDiff: async () => "",
      get: async () => ({
        headSha: "livesha",
        state: "open",
        baseBranch: "main",
        author,
      }),
      getBranchRule: async (branch: string) => {
        ruleReads.push(branch);

        return {
          requiredApprovals,
          codeOwnersReview: false,
          requiredChecks: [],
        };
      },
      listReviews: async () =>
        reviews.map((review) => ({
          id: 1,
          user: "lore",
          state: review.event,
          body: review.body ?? "",
          submitted_at: "2026-10-13T00:00:00Z",
        })),
      resolveReviewThread: async (threadId: string) => {
        resolved.push(threadId);
      },
      listIssueComments: async () =>
        comments.map((body) => ({
          id: 1,
          user: "lore",
          body,
          created_at: "2026-10-13T00:00:00Z",
        })),
    },
    upsertCheckRun: async (input: CheckRunInput) => {
      checks.push(input);
    },
  };
  const deps = {
    project: async (repo: string) => {
      repos.push(repo);

      return project;
    },
    reviewModel: async () => model,
    reviewerFor: async (_repo: string, opener: string | undefined) =>
      opener === "lore-agent[bot]"
        ? async (_number: number, input: CreateReviewInput) => {
            reviewerReviews.push(input);
          }
        : undefined,
  };

  return {
    deps,
    reviews,
    reviewerReviews,
    comments,
    checks,
    repos,
    ruleReads,
    steps,
    resolved,
  };
}

describe("postReviewHandle", () => {
  it("creates the review, upserts the neutral check and reports success with the summary and url", async () => {
    const { deps, reviews, checks } = fakeProject();

    const report = await postReviewHandle(deps)(
      brief({ head_sha: "livesha" }),
      toolsReading(changesRequestedOutput),
    );

    expect(report).toEqual({
      outcome: "success",
      produced: {
        review_summary: "Changes requested, 2 findings",
        review_url: prUrl,
      },
    });
    expect(reviews).toMatchObject([
      { event: "REQUEST_CHANGES", commitId: "livesha" },
    ]);
    expect(checks).toMatchObject([
      {
        headSha: "livesha",
        name: "lore/code-review",
        status: "completed",
        conclusion: "neutral",
      },
    ]);
  });

  it("reports superseded and leaves GitHub untouched when the reviewed commit is no longer the pull request head", async () => {
    const { deps, reviews, checks, resolved } = fakeProject();

    const report = await postReviewHandle(deps)(
      brief({ head_sha: "oldsha", open_threads: "T1" }),
      toolsReading("REVIEW_RESULT:APPROVED"),
    );

    expect({ report, reviews, checks, resolved }).toEqual({
      report: { outcome: "superseded" },
      reviews: [],
      checks: [],
      resolved: [],
    });
  });

  it.each([
    ["lore-agent[bot]", [0, 1]],
    ["gedaiu", [1, 0]],
  ])(
    "posts the review of a pull request %s opened as [Lore's App, lore-reviewer] = %j, inline comments included, since GitHub takes no verdict from the account that opened it",
    async (author, posted) => {
      const { deps, reviews, reviewerReviews } = fakeProject(
        undefined,
        undefined,
        { author },
      );

      await postReviewHandle(deps)(
        brief(),
        toolsReading(changesRequestedOutput),
      );

      expect([reviews.length, reviewerReviews.length]).toEqual(posted);
      expect([...reviews, ...reviewerReviews]).toMatchObject([
        { event: "REQUEST_CHANGES" },
      ]);
    },
  );

  it("looks the head sha up on the pull request when the brief carries none", async () => {
    const { deps, checks } = fakeProject();

    await postReviewHandle(deps)(
      brief(),
      toolsReading("REVIEW_RESULT:APPROVED"),
    );

    expect(checks).toMatchObject([
      { headSha: "livesha", conclusion: "success" },
    ]);
  });

  it("opens the repository re-cinq/lore named by the pull request url", async () => {
    const { deps, repos } = fakeProject();

    await postReviewHandle(deps)(
      brief(),
      toolsReading("REVIEW_RESULT:APPROVED"),
    );

    expect(repos).toEqual(["re-cinq/lore"]);
  });

  it("reads the review out of an NDJSON result envelope", async () => {
    const { deps, reviews } = fakeProject();
    const envelope = JSON.stringify({
      type: "result",
      is_error: false,
      result: changesRequestedOutput,
    });

    await postReviewHandle(deps)(brief(), toolsReading(envelope));

    expect(reviews).toHaveLength(1);
  });

  it("names gemini-3.1-pro-preview in the review body when the floor answers it", async () => {
    const { deps, reviews } = fakeProject(undefined, "gemini-3.1-pro-preview");

    await postReviewHandle(deps)(
      brief(),
      toolsReading("REVIEW_RESULT:APPROVED"),
    );

    expect(reviews[0]?.body).toContain(
      "_Reviewed by `gemini-3.1-pro-preview`_",
    );
  });

  it("names no reviewer in the review body when the floor answers no model", async () => {
    const { deps, reviews } = fakeProject();

    await postReviewHandle(deps)(
      brief(),
      toolsReading("REVIEW_RESULT:APPROVED"),
    );

    expect(reviews[0]?.body).not.toContain("Reviewed by");
  });

  it("throws when every review shape and the plain comment are refused", async () => {
    const { deps } = fakeProject("Forbidden");

    await expect(
      postReviewHandle(deps)(brief(), toolsReading(changesRequestedOutput)),
    ).rejects.toThrow(new Error("Forbidden"));
  });

  it("throws when the output has no verdict", async () => {
    const { deps } = fakeProject();

    await expect(
      postReviewHandle(deps)(brief(), toolsReading("the agent rambled")),
    ).rejects.toThrow(
      new Error(`no review verdict in the output for ${prUrl}`),
    );
  });

  it("throws when the pr_url is not a pull request", async () => {
    const { deps } = fakeProject();

    await expect(
      postReviewHandle(deps)(
        brief({ pr_url: "https://github.com/re-cinq/lore" }),
        toolsReading(changesRequestedOutput),
      ),
    ).rejects.toThrow(
      new Error(
        "not a GitHub pull request url: https://github.com/re-cinq/lore",
      ),
    );
  });
});

describe("Feature Specification: Lore merges on protected repos, and every PR knows what blocks it", () => {
  describe("Code review posts its verdict and never arms auto-merge: the auto-merge loop gives the approval that counts and arms the merge.", () => {
    it("reads the branch rule of the base branch main", async () => {
      const { deps, ruleReads } = fakeProject();

      await postReviewHandle(deps)(
        brief(),
        toolsReading("REVIEW_RESULT:APPROVED"),
      );

      expect(ruleReads).toEqual(["main"]);
    });

    it("given a branch requiring approval, when review approves, then it posts a comment review and arms nothing", async () => {
      const { deps, reviews, steps } = fakeProject(undefined, undefined, {
        requiredApprovals: 1,
      });

      await postReviewHandle(deps)(
        brief(),
        toolsReading("REVIEW_RESULT:APPROVED"),
      );

      expect({ events: reviews.map((r) => r.event), steps }).toEqual({
        events: ["COMMENT"],
        steps: ["review:COMMENT"],
      });
    });

    it("given an unprotected branch, when review approves, then it submits APPROVE", async () => {
      const { deps, reviews } = fakeProject(undefined, undefined, {
        requiredApprovals: 0,
      });

      await postReviewHandle(deps)(
        brief(),
        toolsReading("REVIEW_RESULT:APPROVED"),
      );

      expect(reviews).toMatchObject([{ event: "APPROVE" }]);
    });

    it("given a re-run on the same PR state, when review completes, then it posts the review once", async () => {
      const { deps, reviews } = fakeProject(undefined, undefined, {
        requiredApprovals: 1,
      });
      const handle = postReviewHandle(deps);

      await handle(
        brief({ head_sha: "livesha" }),
        toolsReading("REVIEW_RESULT:APPROVED"),
      );
      await handle(
        brief({ head_sha: "livesha" }),
        toolsReading("REVIEW_RESULT:APPROVED"),
      );

      expect(reviews).toHaveLength(1);
    });
  });
});

describe("an approving re-check settles the findings it was handed", () => {
  it("resolves threads T1 and T2 named in open_threads when the re-check approves", async () => {
    const { deps, resolved } = fakeProject();

    await postReviewHandle(deps)(
      brief({ open_threads: "T1,T2" }),
      toolsReading("REVIEW_RESULT:APPROVED"),
    );

    expect(resolved).toEqual(["T1", "T2"]);
  });

  it("resolves thread T1 when a story re-check handed T1 asks for changes again, since its review states every gap still open anew", async () => {
    const { deps, resolved } = fakeProject();

    await postReviewHandle(deps)(
      brief({ open_threads: "T1", review_run: "run-1" }),
      toolsReading(changesRequestedOutput),
    );

    expect(resolved).toEqual(["T1"]);
  });

  it("resolves no thread when the whole-diff re-check handed T1 asks for changes again", async () => {
    const { deps, resolved } = fakeProject();

    await postReviewHandle(deps)(
      brief({ open_threads: "T1" }),
      toolsReading(changesRequestedOutput),
    );

    expect(resolved).toEqual([]);
  });
});
