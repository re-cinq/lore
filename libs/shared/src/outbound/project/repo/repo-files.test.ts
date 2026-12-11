import { describe, it, expect } from "vitest";
import { RepoFiles } from "./repo-files.js";
import type { GitHubPort } from "../lib/github-port.js";

function fakeGitHub(writes: string[] = []): GitHubPort {
  const files: Record<string, string> = {
    "CLAUDE.md": "# Lore",
    "src/index.ts": "export {};",
  };

  return {
    name: "fake",
    isConfigured: () => true,
    listIssues: async () => [],
    getIssue: async () => null,
    getFileContent: async (repo, path, ref) =>
      repo === "re-cinq/lore" && files[path]
        ? `${files[path]}@${ref ?? "HEAD"}`
        : null,
    listDirectory: async (_repo, path) =>
      path === "src" ? ["src/index.ts"] : [],
    listTree: async () => ["CLAUDE.md", "src/index.ts"],
    getDefaultBranch: async () => "main",
    branchHeadSha: async (repo, branch) => `${repo}@${branch}`,
    listBranchHistory: async () => [],
    listTrackerActivity: async () => [],
    listReleases: async () => [],
    listHooks: async () => [],
    listTags: async () => [],
    getIssueLabels: async () => [],
    listOpenBlockers: async () => [],
    addSubIssue: async () => {},
    updateIssue: async () => {},
    createIssue: async () => ({
      repo: "re-cinq/lore",
      number: 1,
      title: "",
      state: "open",
      labels: [],
    }),
    listLabels: async () => [],
    createLabels: async () => {},
    commentOnIssue: async () => ({ id: 1, url: "" }),
    listEveryIssueComment: async () => [],
    permissionOfLogin: async () => "none",
    closeIssue: async () => {},
    addIssueLabel: async () => {},
    removeIssueLabel: async () => {},
    createBranch: async (_repo, branch, base) => {
      writes.push(`branch:${branch}:${base ?? "main"}`);
    },
    commitFile: async (_repo, branch, { path }) => {
      writes.push(`commit:${branch}:${path}`);
    },
    listIssueComments: async () => [],
    listIssueEvents: async () => [],
    listLinkedPullRequests: async () => [],
    updateIssueComment: async () => {},
    upsertCheckRun: async () => {},
    repository: async () => ({ defaultBranch: "main", visibility: "public" }),
    compareRefs: async () => ({ ahead: 0, behind: 0, files: [] }),
    commitFiles: async () => [],
    commitInfo: async (_repo: string, sha: string) => ({
      sha,
      message: "",
      parents: [],
    }),
    createBranchAt: async (_repo, name, sha) => ({ name, sha }),
    resetBranch: async (_repo, name, sha) => ({ name, sha }),
    commitChanges: async () => ({ sha: "" }),
  };
}

describe("RepoFiles", () => {
  it("reads a file from the repo at the given ref", async () => {
    const repo = new RepoFiles("re-cinq/lore", fakeGitHub());

    expect(await repo.read("CLAUDE.md", "main")).toBe("# Lore@main");
  });

  it("answers the head sha of re-cinq/lore's main branch", async () => {
    const repo = new RepoFiles("re-cinq/lore", fakeGitHub());

    expect(await repo.headSha("main")).toBe("re-cinq/lore@main");
  });

  it("reads strictly through the adapter's strict read, and refuses on an adapter that has none", async () => {
    const strict = new RepoFiles("re-cinq/lore", {
      ...fakeGitHub(),
      getFileContentStrict: async (_repo, path, ref) => `${path}@${ref}`,
    });

    expect(await strict.readStrict("CLAUDE.md", "abc")).toBe("CLAUDE.md@abc");
    await expect(
      new RepoFiles("re-cinq/lore", fakeGitHub()).readStrict(
        "CLAUDE.md",
        "abc",
      ),
    ).rejects.toThrow("fake cannot tell a missing file from a failed read");
  });

  it("returns null for a file the repo does not have", async () => {
    const repo = new RepoFiles("re-cinq/lore", fakeGitHub());

    expect(await repo.read("missing.txt")).toBeNull();
  });

  it("creates a branch and commits a file via the API, repo bound", async () => {
    const writes: string[] = [];
    const repo = new RepoFiles("re-cinq/lore", fakeGitHub(writes));

    await repo.createBranch("feat", "main");
    await repo.commitFile("feat", "docs/x.md", "hi", "docs: x");

    expect(writes).toEqual(["branch:feat:main", "commit:feat:docs/x.md"]);
  });

  it("passes repository, compare and commitFiles through to the port with the repo", async () => {
    const asked: string[] = [];
    const repo = new RepoFiles("re-cinq/lore", {
      ...fakeGitHub(),
      repository: async (name: string) => {
        asked.push(`repository ${name}`);

        return { defaultBranch: "main", visibility: "internal" as const };
      },
      compareRefs: async (name: string, base: string, head: string) => {
        asked.push(`compare ${name} ${base}...${head}`);

        return { ahead: 2, behind: 1, files: [] };
      },
      commitFiles: async (name: string, sha: string) => {
        asked.push(`commitFiles ${name} ${sha}`);

        return [{ filename: "b.md", status: "added" }];
      },
    });

    expect({
      repository: await repo.repository(),
      compare: await repo.compare("main", "feature/x"),
      commitFiles: await repo.commitFiles("abc123"),
      asked,
    }).toEqual({
      repository: { defaultBranch: "main", visibility: "internal" },
      compare: { ahead: 2, behind: 1, files: [] },
      commitFiles: [{ filename: "b.md", status: "added" }],
      asked: [
        "repository re-cinq/lore",
        "compare re-cinq/lore main...feature/x",
        "commitFiles re-cinq/lore abc123",
      ],
    });
  });
});

describe("RepoFiles commit reads", () => {
  it("passes the commits option of compare and the sha of commitInfo through to the port with the repo", async () => {
    const asked: string[] = [];
    const repo = new RepoFiles("re-cinq/lore", {
      ...fakeGitHub(),
      compareRefs: async (
        name: string,
        base: string,
        head: string,
        options?: { commits?: boolean },
      ) => {
        asked.push(`compare ${name} ${base}...${head} ${options?.commits}`);

        return { ahead: 1, behind: 0, files: [] };
      },
      commitInfo: async (name: string, sha: string) => {
        asked.push(`commitInfo ${name} ${sha}`);

        return { sha, message: "merge", parents: ["p1", "p2"] };
      },
    });

    expect({
      compare: await repo.compare("main", "x", { commits: true }),
      commitInfo: await repo.commitInfo("abc123"),
      asked,
    }).toEqual({
      compare: { ahead: 1, behind: 0, files: [] },
      commitInfo: { sha: "abc123", message: "merge", parents: ["p1", "p2"] },
      asked: [
        "compare re-cinq/lore main...x true",
        "commitInfo re-cinq/lore abc123",
      ],
    });
  });
});

describe("RepoFiles git writes", () => {
  it("passes createBranchAt, resetBranch and commitChanges through to the port with the repo", async () => {
    const asked: unknown[] = [];
    const commit = {
      message: "feat: x",
      changes: [{ path: "a.txt", mode: "100644" as const, text: "hi" }],
      expectedHeadSha: "head-sha",
    };
    const repo = new RepoFiles("re-cinq/lore", {
      ...fakeGitHub(),
      createBranchAt: async (name: string, branch: string, sha: string) => {
        asked.push(["createBranchAt", name, branch, sha]);

        return { name: branch, sha };
      },
      resetBranch: async (
        name: string,
        branch: string,
        sha: string,
        guard?: object,
      ) => {
        asked.push(["resetBranch", name, branch, sha, guard]);

        return { name: branch, sha };
      },
      commitChanges: async (name: string, branch: string, input: unknown) => {
        asked.push(["commitChanges", name, branch, input]);

        return { sha: "new-commit" };
      },
    } as never);

    expect({
      created: await repo.createBranchAt("feature/x", "abc123"),
      reset: await repo.resetBranch("feature/x", "abc123", {
        expectedSha: "head-sha",
        backupTag: "backup-1",
      }),
      committed: await repo.commitChanges("feature/x", commit),
      asked,
    }).toEqual({
      created: { name: "feature/x", sha: "abc123" },
      reset: { name: "feature/x", sha: "abc123" },
      committed: { sha: "new-commit" },
      asked: [
        ["createBranchAt", "re-cinq/lore", "feature/x", "abc123"],
        [
          "resetBranch",
          "re-cinq/lore",
          "feature/x",
          "abc123",
          { expectedSha: "head-sha", backupTag: "backup-1" },
        ],
        ["commitChanges", "re-cinq/lore", "feature/x", commit],
      ],
    });
  });
});
