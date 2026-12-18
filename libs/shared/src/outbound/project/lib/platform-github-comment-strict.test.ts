import type { Octokit } from "octokit";
import { describe, expect, it } from "vitest";
import { getIssueCommentStrict } from "./platform-github-comment-strict.js";

const COMMENT = {
  node_id: "IC_kw7",
  html_url: "https://github.com/acme/app/issues/7#issuecomment-901",
  issue_url: "https://api.github.com/repos/acme/app/issues/7",
  created_at: "2026-12-10T09:00:00Z",
  user: { id: 4242, login: "ada", type: "User" },
};

interface Answers {
  comment: () => unknown;
  lastEditedAt?: () => unknown;
}

function github({ comment, lastEditedAt = () => null }: Answers) {
  const asked: unknown[] = [];
  const ok = {
    rest: {
      issues: {
        getComment: async (params: unknown) => {
          asked.push(params);

          return { data: comment() };
        },
      },
    },
    graphql: async (_query: string, variables: unknown) => {
      asked.push(variables);

      return { node: { lastEditedAt: lastEditedAt() } };
    },
  } as unknown as Octokit;

  return { ok, asked };
}

const failing = (status?: number) => () => {
  throw Object.assign(
    new Error(`GitHub answered ${status ?? "nothing"}`),
    status === undefined ? {} : { status },
  );
};

describe("getIssueCommentStrict", () => {
  it("reads comment 901 of acme/app as issue 7's, by person 4242 ada, never edited", async () => {
    const { ok, asked } = github({ comment: () => COMMENT });

    expect({
      comment: await getIssueCommentStrict(ok, "acme/app", 901),
      asked,
    }).toEqual({
      comment: {
        issue: 7,
        authorId: 4242,
        authorLogin: "ada",
        authorIsBot: false,
        createdAt: "2026-12-10T09:00:00Z",
        edited: false,
        url: "https://github.com/acme/app/issues/7#issuecomment-901",
      },
      asked: [
        { owner: "acme", repo: "app", comment_id: 901 },
        { id: "IC_kw7" },
      ],
    });
  });

  it("reads a comment GitHub says was last edited at 2026-12-11 as edited, and one by a Bot as a bot's", async () => {
    const { ok } = github({
      comment: () => ({
        ...COMMENT,
        user: { id: 77, login: "lore[bot]", type: "Bot" },
      }),
      lastEditedAt: () => "2026-12-11T10:00:00Z",
    });

    expect(await getIssueCommentStrict(ok, "acme/app", 901)).toMatchObject({
      authorIsBot: true,
      edited: true,
    });
  });

  it("answers null only to GitHub's 404 and 410, and throws a 403, 500 and a network failure", async () => {
    const read = (status?: number) =>
      getIssueCommentStrict(
        github({ comment: failing(status) }).ok,
        "acme/app",
        901,
      ).then(
        (comment) => comment,
        (error: unknown) => (error as Error).message,
      );

    expect(
      await Promise.all([404, 410, 403, 500, undefined].map(read)),
    ).toEqual([
      null,
      null,
      "GitHub answered 403",
      "GitHub answered 500",
      "GitHub answered nothing",
    ]);
  });

  it("throws when GitHub cannot say whether comment 901 was edited", async () => {
    await expect(
      getIssueCommentStrict(
        github({ comment: () => COMMENT, lastEditedAt: failing() }).ok,
        "acme/app",
        901,
      ),
    ).rejects.toThrow(new Error("GitHub answered nothing"));
  });
});
