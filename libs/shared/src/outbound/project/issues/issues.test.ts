import { describe, it, expect } from "vitest";
import { IssueCollection } from "./issues.js";
import type { GitHubPort, IssueRef } from "../lib/github-port.js";

function fakeGitHub(issues: IssueRef[], calls: string[] = []): GitHubPort {
  return {
    name: "fake",
    isConfigured: () => true,
    listIssues: async (repo, filter) =>
      issues
        .filter((i) => i.repo === repo)
        .filter((i) => !filter?.creator || i.author === filter.creator)
        .filter(
          (i) =>
            !filter?.state ||
            filter.state === "all" ||
            i.state === filter.state,
        ),
    getIssue: async (repo, number) =>
      issues.find((i) => i.repo === repo && i.number === number) ?? null,
    getFileContent: async () => null,
    listDirectory: async () => [],
    listTree: async () => [],
    getDefaultBranch: async () => "main",
    branchHeadSha: async () => "abc123",
    listBranchHistory: async () => [],
    listTrackerActivity: async () => [],
    listReleases: async () => [],
    listHooks: async () => [],
    listTags: async () => [],
    getIssueLabels: async (_repo, number) =>
      issues.find((i) => i.number === number)?.labels ?? [],
    listOpenBlockers: async () => [],
    createIssue: async (repo, title, body, labels) => {
      const ref: IssueRef = {
        repo,
        number: 42,
        title,
        state: "open",
        labels: labels ?? [],
        url: "u",
      };

      issues.push(ref);

      return ref;
    },
    listLabels: async () => [],
    createLabels: async () => {},
    addSubIssue: async (repo, parent, child) => {
      calls.push(`sub:${repo}:${parent}:${child}`);
    },
    updateIssue: async (repo, number, edit) => {
      calls.push(`update:${repo}:${number}:${edit.title}:${edit.body}`);
    },
    commentOnIssue: async (_repo, number, body) => {
      calls.push(`comment:${number}:${body}`);

      return { id: 501, url: "https://gh/c/501" };
    },
    listEveryIssueComment: async () => [
      {
        id: 1,
        author: { login: "lore-agent[bot]", id: 9001 },
        body: "hi",
        createdAt: "2026-12-01T00:00:00Z",
        updatedAt: "2026-12-01T00:00:00Z",
      },
    ],
    permissionOfLogin: async (_repo, login) => login.split("-")[0],
    closeIssue: async (_repo, number, reason) => {
      calls.push(`close:${number}:${reason ?? "completed"}`);
    },
    addIssueLabel: async (_repo, number, label) => {
      calls.push(`addLabel:${number}:${label}`);
    },
    removeIssueLabel: async (_repo, number, label) => {
      calls.push(`removeLabel:${number}:${label}`);
    },
    createBranch: async () => {},
    commitFile: async () => {},
    listIssueComments: async () => [],
    listIssueEvents: async (repo, number) => {
      calls.push(`events:${repo}:${number}`);

      return [
        {
          event: "labeled",
          label: "priority:high",
          createdAt: "2026-11-27T08:00:00Z",
        },
      ];
    },
    listLinkedPullRequests: async () => [],
    updateIssueComment: async () => {},
    upsertCheckRun: async () => {},
    repository: async () => ({ defaultBranch: "main", visibility: "public" }),
    compareRefs: async () => ({ ahead: 0, behind: 0, files: [] }),
    commitFiles: async () => [],
    commitInfo: async (_repo, sha) => ({ sha, message: "", parents: [] }),
    createBranchAt: async (_repo, name, sha) => ({ name, sha }),
    resetBranch: async (_repo, name, sha) => ({ name, sha }),
    commitChanges: async () => ({ sha: "" }),
  };
}

describe("IssueCollection", () => {
  it("lists the closed and open issues opened by alice for creator alice and state all", async () => {
    const issue = (
      number: number,
      author: string,
      state: IssueRef["state"],
    ) => ({
      repo: "re-cinq/lore",
      number,
      title: `issue ${number}`,
      state,
      labels: [],
      author,
    });
    const facade = new IssueCollection(
      "re-cinq/lore",
      fakeGitHub([
        issue(1, "alice", "open"),
        issue(2, "alice", "closed"),
        issue(3, "bob", "open"),
      ]),
    );

    expect(
      (await facade.list({ creator: "alice", state: "all" })).map(
        (i) => i.number,
      ),
    ).toEqual([1, 2]);
  });

  it("returns the GitHubPort issues for the project's repo", async () => {
    const issues: IssueRef[] = [
      {
        repo: "re-cinq/lore",
        number: 1,
        title: "first",
        state: "open",
        labels: ["lore-managed"],
      },
      {
        repo: "re-cinq/lore",
        number: 2,
        title: "second",
        state: "closed",
        labels: [],
      },
      {
        repo: "other/repo",
        number: 9,
        title: "elsewhere",
        state: "open",
        labels: [],
      },
    ];
    const facade = new IssueCollection("re-cinq/lore", fakeGitHub(issues));

    expect(await facade.list()).toEqual([
      {
        repo: "re-cinq/lore",
        number: 1,
        title: "first",
        state: "open",
        labels: ["lore-managed"],
      },
      {
        repo: "re-cinq/lore",
        number: 2,
        title: "second",
        state: "closed",
        labels: [],
      },
    ]);
  });

  it("creates an issue bound to the repo", async () => {
    const facade = new IssueCollection("re-cinq/lore", fakeGitHub([]));

    expect(
      await facade.create("title", "body", ["lore-managed"]),
    ).toMatchObject({
      repo: "re-cinq/lore",
      number: 42,
      title: "title",
      labels: ["lore-managed"],
    });
  });

  it("comments, closes, and labels by number bound to the repo", async () => {
    const calls: string[] = [];
    const facade = new IssueCollection("re-cinq/lore", fakeGitHub([], calls));

    await facade.comment(7, "hi");
    await facade.close(7, "not_planned");
    await facade.addLabel(7, "approved");
    await facade.removeLabel(7, "awaiting-approval");

    expect(calls).toEqual([
      "comment:7:hi",
      "close:7:not_planned",
      "addLabel:7:approved",
      "removeLabel:7:awaiting-approval",
    ]);
  });

  it("links #2261 under #2260 and rewrites #2260's title and body in its own repo", async () => {
    const calls: string[] = [];
    const issues = new IssueCollection("re-cinq/lore", fakeGitHub([], calls));

    await issues.addSubIssue(2260, 2261);
    await issues.update(2260, {
      title: "User story: triage",
      body: "sections",
    });

    expect(calls).toEqual([
      "sub:re-cinq/lore:2260:2261",
      "update:re-cinq/lore:2260:User story: triage:sections",
    ]);
  });

  it("lists #42's issue events bound to its own repo", async () => {
    const calls: string[] = [];
    const issues = new IssueCollection("re-cinq/lore", fakeGitHub([], calls));

    const events = await issues.listEvents(42);

    expect(calls).toEqual(["events:re-cinq/lore:42"]);
    expect(events).toEqual([
      {
        event: "labeled",
        label: "priority:high",
        createdAt: "2026-11-27T08:00:00Z",
      },
    ]);
  });

  it("comment returns the port's id 501 and url", async () => {
    const issues = new IssueCollection("re-cinq/lore", fakeGitHub([]));

    await expect(issues.comment(7, "hello")).resolves.toEqual({
      id: 501,
      url: "https://gh/c/501",
    });
  });

  it("everyComment returns the port's comments of #7", async () => {
    const issues = new IssueCollection("re-cinq/lore", fakeGitHub([]));

    await expect(issues.everyComment(7)).resolves.toEqual([
      {
        id: 1,
        author: { login: "lore-agent[bot]", id: 9001 },
        body: "hi",
        createdAt: "2026-12-01T00:00:00Z",
        updatedAt: "2026-12-01T00:00:00Z",
      },
    ]);
  });

  it("canWrite is true for admin, write and maintain and false for read, triage and none", async () => {
    const issues = new IssueCollection("re-cinq/lore", fakeGitHub([]));
    const levels = ["admin", "write", "maintain", "read", "triage", "none"];

    const answers = await Promise.all(
      levels.map(async (level) => [
        level,
        await issues.canWrite(`${level}-user`),
      ]),
    );

    expect(Object.fromEntries(answers)).toEqual({
      admin: true,
      write: true,
      maintain: true,
      read: false,
      triage: false,
      none: false,
    });
  });

  it("update passes labels story and ready and state closed through to the port", async () => {
    const edits: unknown[] = [];
    const github = {
      ...fakeGitHub([]),
      updateIssue: async (_repo: string, _number: number, edit: unknown) => {
        edits.push(edit);
      },
    };

    await new IssueCollection("re-cinq/lore", github).update(7, {
      labels: ["story", "ready"],
      state: "closed",
    });

    expect(edits).toEqual([{ labels: ["story", "ready"], state: "closed" }]);
  });
});
