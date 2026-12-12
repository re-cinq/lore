import { describe, expect, it } from "vitest";
import type { Octokit } from "octokit";
import { getIssue } from "./platform-github-issues.js";
import { getIssueStrict } from "./platform-github-read-strict.js";

const ISSUE = {
  number: 7,
  title: "Intake",
  state: "open",
  labels: [],
  html_url: "https://github.com/acme/app/issues/7",
  user: { id: 4242 },
};

function github(answer: () => unknown) {
  const asked: unknown[] = [];
  const issues = {
    get: async (params: unknown) => {
      asked.push(params);

      return { data: answer() };
    },
  };

  return { ok: { rest: { issues } } as unknown as Octokit, asked };
}

const failing = (status?: number) => () => {
  throw Object.assign(
    new Error(`GitHub answered ${status ?? "nothing"}`),
    status === undefined ? {} : { status },
  );
};

describe("getIssue", () => {
  it("reads acme/app#7 blocked by 2 issues as blockedByCount 2", async () => {
    const { ok } = github(() => ({
      ...ISSUE,
      issue_dependencies_summary: { total_blocked_by: 2, blocking: 1 },
    }));

    expect(await getIssue(ok, "acme/app", 7)).toMatchObject({
      number: 7,
      blockedByCount: 2,
    });
  });
});

describe("getIssueStrict", () => {
  it("reads acme/app#7 as its state and author", async () => {
    const { ok, asked } = github(() => ISSUE);

    expect({
      issue: await getIssueStrict(ok, "acme/app", 7),
      asked,
    }).toEqual({
      issue: {
        repo: "acme/app",
        number: 7,
        title: "Intake",
        state: "open",
        labels: [],
        url: "https://github.com/acme/app/issues/7",
        authorId: 4242,
      },
      asked: [{ owner: "acme", repo: "app", issue_number: 7 }],
    });
  });

  it("answers null only to GitHub's 404 and 410, and throws a 401, 403, rate limit, 500, 503 and a network failure", async () => {
    const read = (status?: number) =>
      getIssueStrict(github(failing(status)).ok, "acme/app", 7).then(
        (issue) => issue,
        (error: unknown) => (error as Error).message,
      );

    expect(
      await Promise.all(
        [404, 410, 401, 403, 429, 500, 503, undefined].map(read),
      ),
    ).toEqual([
      null,
      null,
      "GitHub answered 401",
      "GitHub answered 403",
      "GitHub answered 429",
      "GitHub answered 500",
      "GitHub answered 503",
      "GitHub answered nothing",
    ]);
  });

  it("leaves getIssue answering null to a 503, as its other callers expect", async () => {
    expect(await getIssue(github(failing(503)).ok, "acme/app", 7)).toBeNull();
  });
});
