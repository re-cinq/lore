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
});
