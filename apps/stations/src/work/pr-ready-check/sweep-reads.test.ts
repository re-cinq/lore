import type { Project } from "@re-cinq/lore-shared";
import type {
  ReviewComment,
  ReviewThread,
} from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { describe, expect, it } from "vitest";
import { prReads } from "./sweep-reads.js";

const threads: ReviewThread[] = [
  {
    id: "T1",
    isResolved: false,
    isOutdated: false,
    comments: [{ databaseId: 1, author: "alice" }],
  },
  {
    id: "T2",
    isResolved: false,
    isOutdated: false,
    comments: [{ databaseId: 2, author: "bob" }],
  },
];
const comments: ReviewComment[] = [
  {
    id: 1,
    path: "src/a.ts",
    line: 3,
    body: "fix",
    user: "alice",
    created_at: "2026-12-01T11:50:00Z",
  },
  {
    id: 2,
    path: "src/b.ts",
    line: 4,
    body: "fix",
    user: "bob",
    created_at: "2026-12-01T11:55:00Z",
  },
];
const project = {
  pulls: {
    listReviewThreads: async () => threads,
    listComments: async () => comments,
  },
} as unknown as Pick<Project, "pulls" | "repo">;
const permissionOf = async (_repo: string, login: string) =>
  login === "alice" ? "write" : "read";

describe("prReads prPeopleThreads", () => {
  it("reads the threads alice, who can write, commented last, and leaves out bob, who can only read", async () => {
    const reads = prReads(async () => project, { permissionOf });

    expect(
      await reads.prPeopleThreads!("re-cinq/lore-security", 7),
    ).toMatchObject([{ lastCommentAt: "2026-12-01T11:50:00Z" }]);
  });
});

describe("prReads per pull request", () => {
  it("reads pull request 12 once for its mergeable, draft and behind facts, and its reviews and comments once for Lore's review and the people's", async () => {
    const reads: string[] = [];
    const counting = {
      pulls: {
        get: async (number: number) => {
          reads.push(`get ${number}`);

          return {
            number,
            branch: "lore/implementation-loop/issue-77",
            mergeable: true,
            draft: false,
          };
        },
        listReviews: async () => {
          reads.push("reviews");

          return [];
        },
        listComments: async () => {
          reads.push("comments");

          return comments;
        },
        listReviewThreads: async () => threads,
        listCommits: async () => [
          { sha: "abc123", date: "2026-12-01T11:00:00Z" },
        ],
      },
      repo: { branchBehindBy: async () => 3 },
    } as unknown as Pick<Project, "pulls" | "repo">;
    const sweep = prReads(async () => counting, { permissionOf });

    const facts = {
      mergeable: await sweep.prMergeable!("re-cinq/lore-security", 12),
      draft: await sweep.prDraft!("re-cinq/lore-security", 12),
      behind: await sweep.prBehindBy!("re-cinq/lore-security", 12),
    };

    await sweep.loreReviewFeedback!("re-cinq/lore-security", 12);
    await sweep.prPeopleThreads!("re-cinq/lore-security", 12);
    await sweep.prPeopleReviews!("re-cinq/lore-security", 12);

    expect({ facts, reads: reads.sort() }).toEqual({
      facts: { mergeable: true, draft: false, behind: 3 },
      reads: ["comments", "get 12", "reviews"],
    });
  });
});
