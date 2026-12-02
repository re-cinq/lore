import { FloorRuns } from "../../outbound/project/runs/runs.js";
import { describe, expect, it } from "vitest";
import type { RunView } from "@re-cinq/floor-client";
import type { CheckRunInput } from "../../outbound/project/lib/github-port.js";
import type {
  FileChangeSummary,
  PullRef,
} from "../../outbound/project/pulls/pull-requests-port.js";
import {
  recordedFloor,
  type FloorRequest,
} from "../../outbound/floor/recorded-floor.js";
import { reviewOrRecheck, type ReviewStartDeps } from "./floor-review-start.js";

const REPO = "re-cinq/develop-app";
const PR_URL = `https://github.com/${REPO}/pull/412`;
const TARGET = { repo: REPO, prNumber: 412, autoReview: true };
const LOGIN_CHANGE: FileChangeSummary[] = [
  {
    filename: "src/login.ts",
    status: "modified",
    patch: ["@@ -1,1 +1,2 @@", " ok", "+audit();"].join("\n"),
  },
];

describe("reviewOrRecheck on a repository whose default branch is not main", () => {
  it("carries sha-old's approval by comparing against develop when baseBranch is absent on the pull request", async () => {
    const comparedBases: string[] = [];
    const { deps, requests, published } = createScene({
      comparedBases,
      netChanges: {
        "develop:sha-old": LOGIN_CHANGE,
        "develop:sha-new": LOGIN_CHANGE,
      },
    });

    await reviewOrRecheck(deps, TARGET);

    expect({
      comparedBases,
      started: startedRequests(requests).length,
      published: published.map(({ headSha, name, conclusion }) => ({
        headSha,
        name,
        conclusion,
      })),
    }).toEqual({
      comparedBases: ["develop", "develop"],
      started: 0,
      published: [
        { headSha: "sha-new", name: "lore/code-review", conclusion: "success" },
      ],
    });
  });

  it("writes develop in the re-check description when a rebased pull request without baseBranch differs from the judged commit", async () => {
    const comparedBases: string[] = [];
    const { deps, requests } = createScene({
      comparedBases,
      netChanges: {
        "develop:sha-old": LOGIN_CHANGE,
        "develop:sha-new": [
          { ...LOGIN_CHANGE[0], patch: ["@@ -1 +1 @@", "+new();"].join("\n") },
        ],
      },
    });

    await reviewOrRecheck(deps, TARGET);
    const body = startedRequests(requests)[0]?.body as
      { startItems?: { description?: { ref?: string } } } | undefined;

    expect({
      comparedBases,
      description: body?.startItems?.description?.ref ?? "",
    }).toEqual({
      comparedBases: ["develop", "develop"],
      description: expect.stringContaining("develop...HEAD"),
    });
  });

  it("starts a re-check over the whole pull request, naming no files, when GitHub cannot compare sha-new against develop", async () => {
    const comparedBases: string[] = [];
    const { deps, requests, published } = createScene({
      comparedBases,
      netChanges: { "develop:sha-old": LOGIN_CHANGE },
    });

    await reviewOrRecheck(deps, TARGET);
    const body = startedRequests(requests)[0]?.body as
      { startItems?: { description?: { ref?: string } } } | undefined;
    const description = body?.startItems?.description?.ref ?? "";

    expect({
      comparedBases,
      started: startedRequests(requests).length,
      published: published.length,
      namesFiles: description.includes("differs only in"),
    }).toEqual({
      comparedBases: ["develop", "develop"],
      started: 1,
      published: 0,
      namesFiles: false,
    });
  });

  it("compares against release and never asks for the default branch when the pull request's baseBranch is release", async () => {
    const comparedBases: string[] = [];
    const { deps, published, defaultBranchReads } = createScene({
      comparedBases,
      baseBranch: "release",
      netChanges: {
        "release:sha-old": LOGIN_CHANGE,
        "release:sha-new": LOGIN_CHANGE,
      },
    });

    await reviewOrRecheck(deps, TARGET);

    expect({
      comparedBases,
      defaultBranchReads: defaultBranchReads(),
      published: published.map(({ headSha, conclusion }) => ({
        headSha,
        conclusion,
      })),
    }).toEqual({
      comparedBases: ["release", "release"],
      defaultBranchReads: 0,
      published: [{ headSha: "sha-new", conclusion: "success" }],
    });
  });
});

function createScene(given: {
  comparedBases: string[];
  netChanges: Record<string, FileChangeSummary[] | null>;
  baseBranch?: string;
}) {
  let defaultBranchReads = 0;
  const published: CheckRunInput[] = [];
  const recorded = recordedFloor((request) => answerFloor(request));
  const pull: PullRef = {
    repo: REPO,
    number: 412,
    title: "Fix login",
    branch: "fix/login",
    state: "open",
    labels: [],
    url: PR_URL,
    author: "gedaiu",
    draft: false,
    headSha: "sha-new",
    body: "",
    baseBranch: given.baseBranch,
  };
  const checks = {
    upsertCheckRun: async (input: CheckRunInput) => {
      published.push(input);
    },
    defaultBranch: async () => {
      defaultBranchReads += 1;

      return "develop";
    },
  };
  const deps: ReviewStartDeps = {
    floor: recorded.floor,
    runs: new FloorRuns(REPO, recorded.floor),
    pulls: {
      get: async () => pull,
      comment: async () => undefined,
      listCommits: async () => [
        {
          sha: "sha-new",
          message: "Fix login",
          date: "2026-11-28T11:00:00.000Z",
        },
      ],
      listReviews: async () => [],
      listComments: async () => [],
      listReviewThreads: async () => [],
      listChecks: async (ref) =>
        ref === "sha-old"
          ? [
              {
                name: "lore/code-review",
                status: "completed",
                conclusion: "success",
              },
            ]
          : [],
      netChange: async (base, head) => {
        given.comparedBases.push(base);

        return given.netChanges[`${base}:${head}`] ?? null;
      },
    },
    checks,
    issues: { get: async () => null },
    uiUrl: "https://lore.test/",
  };

  return {
    deps,
    requests: recorded.requests,
    published,
    defaultBranchReads: () => defaultBranchReads,
  };
}

function answerFloor(request: FloorRequest): unknown {
  if (request.path.startsWith("/assembly-runs?")) {
    const line = new URLSearchParams(request.path.split("?")[1]).get("line");
    const runs =
      line === "code-review"
        ? [
            {
              id: "run-1",
              lineId: "code-review",
              lineHash: "hash",
              repo: `github.com/${REPO}`,
              subjectKey: `pr_url:${PR_URL}`,
              startItems: {
                pr_url: { kind: "value", ref: PR_URL, by: "lore" },
                head_sha: { kind: "value", ref: "sha-old", by: "lore" },
              },
              outcome: "success",
              reason: null,
              createdAt: "2026-11-28T09:00:00.000Z",
              finishedAt: "2026-11-28T10:00:00.000Z",
            } satisfies RunView,
          ]
        : [];

    return { items: runs, nextCursor: null };
  }

  return { run: { id: "run-new" }, joined: false };
}

function startedRequests(requests: FloorRequest[]): FloorRequest[] {
  return requests.filter((request) => request.path.endsWith("/start"));
}
