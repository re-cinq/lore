import {
  ingestWorkflowContent,
  LORE_INGEST_WORKFLOW_CONTENT,
  LORE_INGEST_WORKFLOW_PATH,
  TRACE_IMPACT_WORKFLOW_CONTENT,
  TRACE_IMPACT_WORKFLOW_PATH,
} from "@re-cinq/lore-shared";
import { describe, expect, it } from "vitest";
import { MOVES_OFF, reconcileRepos } from "./reconcile-repos.js";
import {
  identityWorkflow,
  openWorkflowPr,
  settleWorkflowPr,
  WORKFLOW_PR_BRANCH,
} from "./workflow-pr.js";

const READS_SECRET =
  "env:\n  LORE_INGEST_TOKEN: ${{ secrets.LORE_INGEST_TOKEN }}\n";

const BOTH = [LORE_INGEST_WORKFLOW_PATH, TRACE_IMPACT_WORKFLOW_PATH];
const CURRENT_TRACE = identityWorkflow(TRACE_IMPACT_WORKFLOW_CONTENT);
const CURRENT: Record<string, string> = {
  [LORE_INGEST_WORKFLOW_PATH]: identityWorkflow(LORE_INGEST_WORKFLOW_CONTENT),
  [TRACE_IMPACT_WORKFLOW_PATH]: CURRENT_TRACE,
};
const INGEST_READS_SECRET: Record<string, string> = {
  [LORE_INGEST_WORKFLOW_PATH]: READS_SECRET,
  [TRACE_IMPACT_WORKFLOW_PATH]: CURRENT_TRACE,
};

const LORE = "lore-app[bot]";

function scene(
  installed: string[],
  held: string | Record<string, string> = READS_SECRET,
) {
  const textOf = (path: string) =>
    typeof held === "string" ? held : held[path];
  const committed = new Map<string, string>();
  const opened: { branch: string; title: string }[] = [];
  const branches: string[] = [];
  const deps = {
    repo: {
      readStrict: (path: string) =>
        Promise.resolve(installed.includes(path) ? textOf(path) : null),
      branchExists: async () => false,
      createBranch: (branch: string) => {
        branches.push(branch);

        return Promise.resolve();
      },
      deleteBranch: async () => undefined,
      headSha: async () => "sha-main",
      defaultBranch: () => Promise.resolve("main"),
      commitFile: (_branch: string, path: string, content: string) => {
        committed.set(path, content);

        return Promise.resolve();
      },
    },
    pulls: {
      list: () => Promise.resolve([]),
      open: (branch: string, draft: { title: string }) => {
        opened.push({ branch, title: draft.title });

        return Promise.resolve({ number: 7, branch } as never);
      },
      close: () => Promise.resolve(),
    },
    appLogin: () => Promise.resolve(LORE),
  };

  return { deps, committed, opened, branches };
}

describe("openWorkflowPr", () => {
  it("opens one pull request committing identity-only workflows for the installed files alone", async () => {
    const { deps, committed, opened } = scene([
      LORE_INGEST_WORKFLOW_PATH,
      TRACE_IMPACT_WORKFLOW_PATH,
    ]);

    await openWorkflowPr(deps);

    expect({
      opened: opened.length,
      files: [...committed.keys()].sort(),
      anyMentionsToken: [...committed.values()].some(
        (text) =>
          /TOKEN repository secret is not set/.test(text) ||
          text.includes("LORE_INGEST_TOKEN"),
      ),
      ingestIsRewritten:
        committed.get(LORE_INGEST_WORKFLOW_PATH) ===
        identityWorkflow(LORE_INGEST_WORKFLOW_CONTENT),
    }).toEqual({
      opened: 1,
      files: [LORE_INGEST_WORKFLOW_PATH, TRACE_IMPACT_WORKFLOW_PATH].sort(),
      anyMentionsToken: false,
      ingestIsRewritten: true,
    });
  });

  it("commits the identity-only ingest workflow naming develop to a repository whose default branch is develop, reading the default branch once", async () => {
    const { deps, committed } = scene([LORE_INGEST_WORKFLOW_PATH]);
    let reads = 0;

    await openWorkflowPr({
      ...deps,
      repo: {
        ...deps.repo,
        deleteBranch: async () => undefined,
        headSha: async () => "sha-main",
        defaultBranch: () => {
          reads += 1;

          return Promise.resolve("develop");
        },
      },
    });

    expect({
      reads,
      ingest:
        committed.get(LORE_INGEST_WORKFLOW_PATH) ===
        identityWorkflow(ingestWorkflowContent("develop")),
    }).toEqual({ reads: 1, ingest: true });
  });

  it("adds lore-trace-impact.yml where an identity repository has none", async () => {
    const { deps, committed } = scene([LORE_INGEST_WORKFLOW_PATH]);

    await openWorkflowPr(deps);

    expect({
      files: [...committed.keys()],
      trace: committed.get(TRACE_IMPACT_WORKFLOW_PATH) === CURRENT_TRACE,
    }).toEqual({ files: BOTH, trace: true });
  });
});

describe("settleWorkflowPr", () => {
  it("answers true without opening anything while the workflows on the default branch are current and read no secret", async () => {
    const { deps, opened } = scene(BOTH, CURRENT);

    const done = await settleWorkflowPr({
      ...deps,
      pulls: { ...deps.pulls, listByHead: () => Promise.resolve([]) },
    });

    expect({ done, opened }).toEqual({ done: true, opened: [] });
  });

  it("opens the pull request again, and answers false, when one merged before and the workflow reads the secret again", async () => {
    const { deps, opened } = scene([LORE_INGEST_WORKFLOW_PATH]);
    const merged = {
      number: 7,
      branch: "b",
      state: "merged",
      author: LORE,
      headSha: "sha",
    } as never;

    const done = await settleWorkflowPr({
      ...deps,
      pulls: { ...deps.pulls, listByHead: () => Promise.resolve([merged]) },
    });

    expect({ done, opened: opened.map((pr) => pr.branch) }).toEqual({
      done: false,
      opened: [WORKFLOW_PR_BRANCH],
    });
  });

  it("opens a fresh workflow pull request when the only one on the branch was closed unmerged", async () => {
    const { deps, committed, opened } = scene(BOTH, INGEST_READS_SECRET);
    const closed = {
      number: 7,
      branch: "b",
      state: "closed",
      author: LORE,
      headSha: "sha",
    } as never;

    const done = await settleWorkflowPr({
      ...deps,
      pulls: { ...deps.pulls, listByHead: () => Promise.resolve([closed]) },
    });

    expect({
      done,
      opened: opened.map((pr) => pr.branch),
      committed: [...committed.keys()],
    }).toEqual({
      done: false,
      opened: [WORKFLOW_PR_BRANCH],
      committed: [LORE_INGEST_WORKFLOW_PATH],
    });
  });

  it("opens no second workflow pull request and commits nothing while one is open on the branch", async () => {
    const { deps, committed, opened, branches } = scene([
      LORE_INGEST_WORKFLOW_PATH,
    ]);
    const open = {
      number: 7,
      branch: "b",
      state: "open",
      author: LORE,
      headSha: "sha",
    } as never;

    const done = await settleWorkflowPr({
      ...deps,
      pulls: { ...deps.pulls, listByHead: () => Promise.resolve([open]) },
    });

    expect({
      done,
      opened,
      branches,
      committed: [...committed.keys()],
    }).toEqual({ done: false, opened: [], branches: [], committed: [] });
  });

  it("adds both workflows in one pull request to an identity repository with neither file, and answers true because none reads the secret", async () => {
    const { deps, committed, opened, branches } = scene([]);

    const done = await settleWorkflowPr({
      ...deps,
      pulls: { ...deps.pulls, listByHead: () => Promise.resolve([]) },
    });

    expect({
      done,
      opened,
      branches,
      committed: [...committed.keys()],
    }).toEqual({
      done: true,
      opened: [{ branch: WORKFLOW_PR_BRANCH, title: "Update Lore workflows" }],
      branches: [WORKFLOW_PR_BRANCH],
      committed: BOTH,
    });
  });
});

describe("settleWorkflowPr refusals", () => {
  it("rejects and opens nothing when GitHub's pull request listing errors", async () => {
    const { deps, committed, opened } = scene([LORE_INGEST_WORKFLOW_PATH]);

    const settled = settleWorkflowPr({
      ...deps,
      pulls: {
        ...deps.pulls,
        listByHead: () => Promise.reject(new Error("502 Bad Gateway")),
      },
    });

    await expect(settled).rejects.toThrow("502 Bad Gateway");
    expect({ committed: [...committed.keys()], opened }).toEqual({
      committed: [],
      opened: [],
    });
  });

  it("does not take a closed, unmerged workflow pull request for a merged one", async () => {
    const { deps } = scene([LORE_INGEST_WORKFLOW_PATH]);
    const closed = {
      number: 7,
      branch: "b",
      state: "closed",
      author: LORE,
      headSha: "sha",
    } as never;

    const done = await settleWorkflowPr({
      ...deps,
      pulls: { ...deps.pulls, listByHead: () => Promise.resolve([closed]) },
    });

    expect(done).toBe(false);
  });
});

describe("reconcileRepos workflow step refusals", () => {
  const answer = (webhook: string) => ({
    status: 200,
    body: JSON.stringify({ webhook, ci_auth: "kept", errors: [] }),
  });

  function sweep(
    answers: Record<string, { status: number; body: string }>,
    workflow: (repo: string) => Promise<boolean>,
  ) {
    const asked: string[] = [];
    const logged: string[] = [];
    const deps = {
      repos: () => Promise.resolve(Object.keys(answers)),
      reconcile: (repo: string) => Promise.resolve(answers[repo]),
      workflow: (repo: string) => {
        asked.push(repo);

        return workflow(repo);
      },
      log: (line: string) => {
        logged.push(line);
      },
    };

    return { deps, asked, logged };
  }

  it("counts a repository failed, never moved, when its workflow step errors", async () => {
    const { deps, logged } = sweep({ "o/a": answer("moved") }, () =>
      Promise.reject(new Error("GitHub timed out")),
    );

    expect(await reconcileRepos(deps)).toBe(
      "repository moves: 0 moved, 0 pending, 1 failed (o/a)",
    );
    expect(logged.some((line) => line.includes("GitHub timed out"))).toBe(true);
  });

  it("opens no workflow pull request for a repository lore-api refused or failed", async () => {
    const { deps, asked } = sweep(
      {
        "o/a": { status: 403, body: "forbidden" },
        "o/b": answer("failed"),
        "o/c": { status: 200, body: "<html>" },
      },
      async () => true,
    );

    expect(await reconcileRepos(deps)).toBe(
      "repository moves: 0 moved, 0 pending, 3 failed (o/a, o/b, o/c)",
    );
    expect(asked).toEqual([]);
  });

  it("still runs the workflow step for a repository once lore-api answers that repository moves are off (#4340)", async () => {
    const { deps, asked } = sweep(
      { "o/a": { status: 503, body: "repository_moves_off" } },
      async () => true,
    );

    expect(await reconcileRepos(deps)).toBe(MOVES_OFF);
    expect(asked).toEqual(["o/a"]);
  });
});
