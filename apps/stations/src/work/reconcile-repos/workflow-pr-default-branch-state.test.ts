import {
  identityWorkflow,
  LORE_INGEST_WORKFLOW_CONTENT,
  LORE_INGEST_WORKFLOW_PATH,
  TRACE_IMPACT_WORKFLOW_CONTENT,
  TRACE_IMPACT_WORKFLOW_PATH,
} from "@re-cinq/lore-shared";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { describe, expect, it } from "vitest";
import { LORE_TESTS_WORKFLOW_PATH } from "./tests-workflow.js";
import { settleWorkflowPr, WORKFLOW_PR_BRANCH } from "./workflow-pr.js";

const OLD_FORM = `jobs:
  ingest:
    runs-on: ubuntu-latest
    steps:
      - name: Notify Lore to ingest
        env:
          LORE_INGEST_TOKEN: \${{ secrets.LORE_INGEST_TOKEN }}
        run: ./lore-code-trace --post
`;
const OLD_TESTS = `name: Lore Tests
permissions:
  contents: read
${OLD_FORM}`;
const ALL_OLD: Record<string, string> = {
  [LORE_INGEST_WORKFLOW_PATH]: OLD_FORM,
  [TRACE_IMPACT_WORKFLOW_PATH]: OLD_FORM,
  [LORE_TESTS_WORKFLOW_PATH]: OLD_TESTS,
};
const ALL_MOVED: Record<string, string> = {
  [LORE_INGEST_WORKFLOW_PATH]: identityWorkflow(LORE_INGEST_WORKFLOW_CONTENT),
  [TRACE_IMPACT_WORKFLOW_PATH]: identityWorkflow(TRACE_IMPACT_WORKFLOW_CONTENT),
  [LORE_TESTS_WORKFLOW_PATH]: OLD_TESTS.replace(
    "LORE_INGEST_TOKEN: ${{ secrets.LORE_INGEST_TOKEN }}",
    "LORE_CI_AUTH: identity",
  ),
};
const THREE = [
  LORE_INGEST_WORKFLOW_PATH,
  LORE_TESTS_WORKFLOW_PATH,
  TRACE_IMPACT_WORKFLOW_PATH,
].sort();

function scene(files: Record<string, string>, onBranch: string[] = []) {
  const committed = new Map<string, string>();
  const opened: string[] = [];
  const asked: string[] = [];
  const deps = {
    repo: {
      read: (path: string) => {
        asked.push(`read ${path}`);

        return Promise.resolve(files[path] ?? null);
      },
      branchExists: async () => true,
      createBranch: () => Promise.resolve(),
      defaultBranch: () => Promise.resolve("main"),
      commitFile: (_branch: string, path: string, content: string) => {
        committed.set(path, content);

        return Promise.resolve();
      },
    },
    pulls: {
      list: () => Promise.resolve([]),
      listByHead: () => {
        asked.push("list pull requests");

        return Promise.resolve(
          onBranch.map((state) => ({ number: 2, state }) as PullRef),
        );
      },
      open: (branch: string) => {
        opened.push(branch);

        return Promise.resolve({ number: 4, branch } as never);
      },
    },
  };
  const stale = () => {
    asked.push("stale");

    return Promise.resolve();
  };

  return { deps, committed, opened, asked, stale };
}

describe("settleWorkflowPr decides from the default branch", () => {
  it("opens one pull request with all three workflows when an earlier one merged and a re-onboarding by an older release put the old forms back", async () => {
    const { deps, committed, opened } = scene(ALL_OLD, ["merged"]);

    expect({
      moved: await settleWorkflowPr(deps),
      opened,
      files: [...committed.keys()].sort(),
      stillReadSecret: [...committed.values()].filter((text) =>
        text.includes("LORE_INGEST_TOKEN"),
      ).length,
    }).toEqual({
      moved: false,
      opened: [WORKFLOW_PR_BRANCH],
      files: THREE,
      stillReadSecret: 0,
    });
  });

  it("is moved, with no pull request opened and none listed, when no workflow on the default branch reads the secret", async () => {
    const { deps, opened, asked } = scene(ALL_MOVED, ["merged"]);

    expect({
      moved: await settleWorkflowPr(deps),
      opened,
      asked: asked.sort(),
    }).toEqual({
      moved: true,
      opened: [],
      asked: THREE.map((path) => `read ${path}`),
    });
  });

  it("is not moved by a merged pull request alone", async () => {
    const { deps } = scene(
      { ...ALL_MOVED, [LORE_INGEST_WORKFLOW_PATH]: OLD_FORM },
      ["merged"],
    );

    expect(await settleWorkflowPr(deps)).toBe(false);
  });

  it("waits, committing nothing, while a pull request is open and a workflow still reads the secret", async () => {
    const { deps, committed, opened } = scene(ALL_OLD, ["merged", "open"]);

    expect({
      moved: await settleWorkflowPr(deps),
      opened,
      committed: committed.size,
    }).toEqual({ moved: false, opened: [], committed: 0 });
  });

  it("opens ONE pull request with every workflow that needs it on a repository that never moved", async () => {
    const { deps, committed, opened } = scene(ALL_OLD);

    await settleWorkflowPr(deps);

    expect({ opened, files: [...committed.keys()].sort() }).toEqual({
      opened: [WORKFLOW_PR_BRANCH],
      files: THREE,
    });
  });

  it("leaves a Lore workflow alone that reads no secret, whatever form it has", async () => {
    const { deps, committed } = scene({
      ...ALL_OLD,
      [TRACE_IMPACT_WORKFLOW_PATH]: "name: a form of its own\n",
    });

    await settleWorkflowPr(deps);

    expect([...committed.keys()].sort()).toEqual(
      [LORE_INGEST_WORKFLOW_PATH, LORE_TESTS_WORKFLOW_PATH].sort(),
    );
  });

  it("reads each workflow once a run", async () => {
    const { deps, asked } = scene(ALL_OLD);

    await settleWorkflowPr(deps);

    expect(asked.filter((ask) => ask.startsWith("read ")).sort()).toEqual(
      THREE.map((path) => `read ${path}`),
    );
  });
});

describe("settleWorkflowPr for a row recorded as moved", () => {
  it("says so once it knows that lore-ingest.yml went back to the old form, before it asks GitHub for anything else, and opens the pull request for it", async () => {
    const { deps, committed, asked, stale } = scene({
      ...ALL_MOVED,
      [LORE_INGEST_WORKFLOW_PATH]: OLD_FORM,
    });

    expect({
      moved: await settleWorkflowPr(deps, stale),
      files: [...committed.keys()],
      order: asked.filter((ask) => !ask.startsWith("read ")),
    }).toEqual({
      moved: false,
      files: [LORE_INGEST_WORKFLOW_PATH],
      order: ["stale", "list pull requests"],
    });
  });

  it("does not say so while no workflow reads the secret", async () => {
    const { deps, asked, stale } = scene(ALL_MOVED);

    expect({
      moved: await settleWorkflowPr(deps, stale),
      stale: asked.includes("stale"),
    }).toEqual({ moved: true, stale: false });
  });
});

describe("settleWorkflowPr refusals", () => {
  it("rejects without saying the row is stale when a workflow cannot be read", async () => {
    const { deps, asked, stale, opened } = scene(ALL_OLD);

    deps.repo.read = (path: string) =>
      path === TRACE_IMPACT_WORKFLOW_PATH
        ? Promise.reject(new Error("read timed out"))
        : Promise.resolve(ALL_OLD[path] ?? null);

    await expect(settleWorkflowPr(deps, stale)).rejects.toThrow(
      "read timed out",
    );
    expect({ asked, opened }).toEqual({ asked: [], opened: [] });
  });
});
