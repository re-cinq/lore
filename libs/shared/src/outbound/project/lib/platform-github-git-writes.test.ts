import { describe, it, expect, vi, beforeEach } from "vitest";
import { PlatformGitHub } from "./platform-github.js";

interface GitCall {
  method: string;
  params: Record<string, unknown>;
}

const state: {
  gitCalls: GitCall[];
  headSha: string;
  baseTree: string;
  blobCount: number;
  failing?: { method: string; status: number; message: string };
  graphqlCalls: Array<{ query: string; variables: Record<string, unknown> }>;
  graphqlRefusal?: string;
  graphqlFailureStatus?: number;
  tags: Record<string, string>;
  tagReadFailureStatus?: number;
  pullUpdateCall?: Record<string, unknown>;
  updatedPull?: Record<string, unknown>;
} = {
  gitCalls: [],
  graphqlCalls: [],
  tags: {},
  headSha: "head-sha",
  baseTree: "base-tree",
  blobCount: 0,
};

function recorded<T>(
  method: string,
  answer: (p: Record<string, unknown>) => T,
) {
  return async (params: Record<string, unknown>) => {
    state.gitCalls.push({ method, params });

    if (state.failing?.method === method) {
      throw Object.assign(new Error(state.failing.message), {
        status: state.failing.status,
      });
    }

    return { data: answer(params) };
  };
}

vi.mock("octokit", () => ({
  Octokit: class {
    hook = { before: () => {} };
    auth = async () => ({ token: "t" });
    graphql = async (query: string, variables: Record<string, unknown>) => {
      state.graphqlCalls.push({ query, variables });

      if (state.graphqlRefusal) {
        throw Object.assign(new Error(state.graphqlRefusal), {
          errors: [{ message: state.graphqlRefusal }],
        });
      }

      if (state.graphqlFailureStatus) {
        throw Object.assign(new Error("Something went wrong"), {
          status: state.graphqlFailureStatus,
        });
      }

      return { updateRefs: { clientMutationId: null } };
    };
    rest = {
      repos: {
        get: async () => ({ data: { node_id: "R_node" } }),
      },
      pulls: {
        update: async (params: Record<string, unknown>) => {
          state.pullUpdateCall = params;

          return { data: state.updatedPull };
        },
      },
      git: {
        getRef: recorded("getRef", ({ ref }) => {
          const tag = String(ref).replace(/^tags\//, "");

          if (tag === ref) {
            return { object: { sha: state.headSha } };
          }

          if (state.tagReadFailureStatus) {
            throw Object.assign(new Error("Bad Gateway"), {
              status: state.tagReadFailureStatus,
            });
          }

          if (!(tag in state.tags)) {
            throw Object.assign(new Error("Not Found"), { status: 404 });
          }

          return { object: { sha: state.tags[tag] } };
        }),
        getCommit: recorded("getCommit", () => ({
          tree: { sha: state.baseTree },
        })),
        createRef: recorded("createRef", () => ({})),
        updateRef: recorded("updateRef", () => ({})),
        createBlob: recorded("createBlob", () => ({
          sha: `blob-${(state.blobCount += 1)}`,
        })),
        createTree: recorded("createTree", () => ({ sha: "new-tree" })),
        createCommit: recorded("createCommit", () => ({ sha: "new-commit" })),
      },
    };
  },
}));

const target = { owner: "re-cinq", repo: "lore" };

describe("PlatformGitHub git writes", () => {
  const gh = () => new PlatformGitHub({ GITHUB_TOKEN: "gh-token" });
  const statusOf = (error: { status?: number }) => ({ status: error.status });

  beforeEach(() => {
    state.gitCalls = [];
    state.graphqlCalls = [];
    state.graphqlRefusal = undefined;
    state.graphqlFailureStatus = undefined;
    state.tags = {};
    state.tagReadFailureStatus = undefined;
    state.headSha = "head-sha";
    state.baseTree = "base-tree";
    state.blobCount = 0;
    state.failing = undefined;
    state.pullUpdateCall = undefined;
    state.updatedPull = undefined;
  });

  describe("createBranchAt", () => {
    it("creates refs/heads/feature/x at abc123 and answers its name and sha", async () => {
      const branch = await gh().createBranchAt(
        "re-cinq/lore",
        "feature/x",
        "abc123",
      );

      expect({ branch, calls: state.gitCalls }).toEqual({
        branch: { name: "feature/x", sha: "abc123" },
        calls: [
          {
            method: "createRef",
            params: { ...target, ref: "refs/heads/feature/x", sha: "abc123" },
          },
        ],
      });
    });

    it("rejects with status 409 when GitHub answers 422 Reference already exists", async () => {
      state.failing = {
        method: "createRef",
        status: 422,
        message: "Reference already exists",
      };

      expect(
        await gh()
          .createBranchAt("re-cinq/lore", "feature/x", "abc123")
          .catch(statusOf),
      ).toEqual({ status: 409 });
    });
  });

  describe("resetBranch", () => {
    it("force-updates heads/feature/x to abc123 and answers its name and sha", async () => {
      const branch = await gh().resetBranch(
        "re-cinq/lore",
        "feature/x",
        "abc123",
      );

      expect({ branch, calls: state.gitCalls }).toEqual({
        branch: { name: "feature/x", sha: "abc123" },
        calls: [
          {
            method: "updateRef",
            params: {
              ...target,
              ref: "heads/feature/x",
              sha: "abc123",
              force: true,
            },
          },
        ],
      });
    });

    it("updates after reading a head equal to expectedSha", async () => {
      await gh().resetBranch("re-cinq/lore", "feature/x", "abc123", {
        expectedSha: "head-sha",
      });

      expect(state.gitCalls).toEqual([
        { method: "getRef", params: { ...target, ref: "heads/feature/x" } },
        {
          method: "updateRef",
          params: {
            ...target,
            ref: "heads/feature/x",
            sha: "abc123",
            force: true,
          },
        },
      ]);
    });

    it("rejects with status 409 and updates nothing when the head differs from expectedSha", async () => {
      const outcome = await gh()
        .resetBranch("re-cinq/lore", "feature/x", "abc123", {
          expectedSha: "other-sha",
        })
        .catch(statusOf);

      expect({ outcome, calls: state.gitCalls }).toEqual({
        outcome: { status: 409 },
        calls: [
          { method: "getRef", params: { ...target, ref: "heads/feature/x" } },
        ],
      });
    });
  });

  describe("resetBranch with a backup tag", () => {
    const ZEROS = "0".repeat(40);

    it("moves heads/feature/x and makes refs/tags/backup-1 in one updateRefs mutation on the repository node id", async () => {
      const branch = await gh().resetBranch(
        "re-cinq/lore",
        "feature/x",
        "abc123",
        { expectedSha: "head-sha", backupTag: "backup-1" },
      );

      expect({
        branch,
        gitCalls: state.gitCalls,
        graphql: state.graphqlCalls.map(({ variables }) => variables),
      }).toEqual({
        branch: { name: "feature/x", sha: "abc123" },
        gitCalls: [],
        graphql: [
          {
            input: {
              repositoryId: "R_node",
              refUpdates: [
                {
                  name: "refs/tags/backup-1",
                  beforeOid: ZEROS,
                  afterOid: "head-sha",
                },
                {
                  name: "refs/heads/feature/x",
                  beforeOid: "head-sha",
                  afterOid: "abc123",
                  force: true,
                },
              ],
            },
          },
        ],
      });
    });

    it("rejects with status 409 when GitHub refuses the mutation with errors", async () => {
      state.graphqlRefusal = "the branch moved";

      const outcome = await gh()
        .resetBranch("re-cinq/lore", "feature/x", "abc123", {
          expectedSha: "head-sha",
          backupTag: "backup-1",
        })
        .catch(statusOf);

      expect({ outcome, gitCalls: state.gitCalls }).toEqual({
        outcome: { status: 409 },
        gitCalls: [],
      });
    });

    const resetWithBackup = () =>
      gh()
        .resetBranch("re-cinq/lore", "feature/x", "abc123", {
          expectedSha: "head-sha",
          backupTag: "backup-1",
        })
        .catch(statusOf);
    const readsOnly = () => state.gitCalls.map(({ params }) => params.ref);

    it("rejects with status 409 when GitHub answers 500 and heads/feature/x ends at moved-sha, not head-sha", async () => {
      state.graphqlFailureStatus = 500;
      state.headSha = "moved-sha";

      expect({ outcome: await resetWithBackup(), reads: readsOnly() }).toEqual({
        outcome: { status: 409 },
        reads: ["heads/feature/x"],
      });
    });

    it("rejects with status 409 when GitHub answers 500 and refs/tags/backup-1 already exists", async () => {
      state.graphqlFailureStatus = 500;
      state.tags = { "backup-1": "old-sha" };

      expect({ outcome: await resetWithBackup(), reads: readsOnly() }).toEqual({
        outcome: { status: 409 },
        reads: ["heads/feature/x", "tags/backup-1"],
      });
    });

    it("passes GitHub's 500 on when heads/feature/x still ends at head-sha and backup-1 is free", async () => {
      state.graphqlFailureStatus = 500;

      expect(await resetWithBackup()).toEqual({ status: 500 });
    });

    it("passes on a 502 from reading refs/tags/backup-1 after GitHub answers 500", async () => {
      state.graphqlFailureStatus = 500;
      state.tagReadFailureStatus = 502;

      expect(await resetWithBackup()).toEqual({ status: 502 });
    });
  });

  describe("commitChanges", () => {
    const readHead = [
      { method: "getRef", params: { ...target, ref: "heads/feature/x" } },
      {
        method: "getCommit",
        params: { ...target, commit_sha: "head-sha" },
      },
    ];
    const commitTail = (
      tree: Array<Record<string, unknown>>,
      message = "feat: x",
    ) => [
      {
        method: "createTree",
        params: { ...target, base_tree: "base-tree", tree },
      },
      {
        method: "createCommit",
        params: { ...target, message, tree: "new-tree", parents: ["head-sha"] },
      },
      {
        method: "updateRef",
        params: {
          ...target,
          ref: "heads/feature/x",
          sha: "new-commit",
          force: false,
        },
      },
    ];
    const commit = (changes: unknown[], expectedHeadSha?: string) =>
      gh().commitChanges("re-cinq/lore", "feature/x", {
        message: "feat: x",
        changes,
        expectedHeadSha,
      } as never);

    it("commits a 100644 text file as a utf-8 blob in a tree on the head's tree and answers the new sha", async () => {
      const result = await commit([
        { path: "a.txt", mode: "100644", text: "hi" },
      ]);

      expect({ result, calls: state.gitCalls }).toEqual({
        result: { sha: "new-commit" },
        calls: [
          ...readHead,
          {
            method: "createBlob",
            params: { ...target, content: "hi", encoding: "utf-8" },
          },
          ...commitTail([
            { path: "a.txt", mode: "100644", type: "blob", sha: "blob-1" },
          ]),
        ],
      });
    });

    it("commits a 100755 base64 file as a base64 blob with mode 100755", async () => {
      await commit([{ path: "run.sh", mode: "100755", base64: "aGk=" }]);

      expect(state.gitCalls.slice(2)).toEqual([
        {
          method: "createBlob",
          params: { ...target, content: "aGk=", encoding: "base64" },
        },
        ...commitTail([
          { path: "run.sh", mode: "100755", type: "blob", sha: "blob-1" },
        ]),
      ]);
    });

    it("commits a 120000 symbolic link as a blob of its target text", async () => {
      await commit([{ path: "link", mode: "120000", text: "a.txt" }]);

      expect(state.gitCalls.slice(2)).toEqual([
        {
          method: "createBlob",
          params: { ...target, content: "a.txt", encoding: "utf-8" },
        },
        ...commitTail([
          { path: "link", mode: "120000", type: "blob", sha: "blob-1" },
        ]),
      ]);
    });

    it("commits a 160000 submodule at sha 5ub with no blob", async () => {
      await commit([{ path: "vendor/lib", mode: "160000", sha: "5ub" }]);

      expect(state.gitCalls.slice(2)).toEqual(
        commitTail([
          { path: "vendor/lib", mode: "160000", type: "commit", sha: "5ub" },
        ]),
      );
    });

    it("commits a deletion as a tree entry with sha null and no blob", async () => {
      await commit([{ path: "old.txt", delete: true }]);

      expect(state.gitCalls.slice(2)).toEqual(
        commitTail([
          { path: "old.txt", mode: "100644", type: "blob", sha: null },
        ]),
      );
    });

    it("rejects with status 409 and writes no blob, tree or commit when the head differs from expectedHeadSha", async () => {
      const outcome = await commit(
        [{ path: "a.txt", mode: "100644", text: "hi" }],
        "other-sha",
      ).catch(statusOf);

      expect({ outcome, methods: state.gitCalls.map((c) => c.method) }).toEqual(
        { outcome: { status: 409 }, methods: ["getRef"] },
      );
    });

    it("rejects with status 409 when GitHub refuses the non-forced ref update with 422", async () => {
      state.failing = {
        method: "updateRef",
        status: 422,
        message: "Update is not a fast forward",
      };

      expect(
        await commit([{ path: "a.txt", mode: "100644", text: "hi" }]).catch(
          statusOf,
        ),
      ).toEqual({ status: 409 });
    });
  });

  describe("update pull request", () => {
    it("sends only the given keys to pulls.update and answers the updated pull as a PullRef", async () => {
      state.updatedPull = {
        number: 7,
        title: "New title",
        head: { ref: "feat/x", sha: "deadbeef" },
        state: "closed",
        html_url: "https://gh/pr/7",
        user: { login: "bob" },
      };
      const pull = await gh().update("re-cinq/lore", 7, {
        title: "New title",
        state: "closed",
      });

      expect({ pull, call: state.pullUpdateCall }).toEqual({
        pull: {
          repo: "re-cinq/lore",
          number: 7,
          title: "New title",
          branch: "feat/x",
          state: "closed",
          labels: [],
          url: "https://gh/pr/7",
          author: "bob",
          draft: false,
          headSha: "deadbeef",
          mergeable: undefined,
          autoMerge: false,
        },
        call: {
          ...target,
          pull_number: 7,
          title: "New title",
          state: "closed",
        },
      });
    });
  });
});
