import {
  identityWorkflow,
  LORE_INGEST_WORKFLOW_CONTENT,
  LORE_INGEST_WORKFLOW_PATH,
  sectionIsEmpty,
} from "@re-cinq/lore-shared";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { describe, expect, it } from "vitest";
import { LORE_TESTS_WORKFLOW_PATH } from "./tests-workflow.js";
import {
  settleTestsWorkflow,
  settleWorkflowPr,
  WORKFLOW_PR_BRANCH,
} from "./workflow-pr.js";

const READS_SECRET = `name: Lore Tests
permissions:
  contents: read
jobs:
  tests:
    runs-on: ubuntu-latest
    steps:
      - name: Run tests and ingest to Lore
        env:
          LORE_INGEST_TOKEN: \${{ secrets.LORE_INGEST_TOKEN }}
        run: ./lore-code-trace --post || echo "::warning::Lore test ingest failed"
`;
const MOVED = READS_SECRET.replace(
  "LORE_INGEST_TOKEN: ${{ secrets.LORE_INGEST_TOKEN }}",
  "LORE_CI_AUTH: identity",
).replace("  contents: read\n", "  contents: read\n  id-token: write\n");
const NOT_RECOGNISED = READS_SECRET.replace(
  "permissions:\n  contents: read\n",
  "permissions: read-all\n",
);

function scene(files: Record<string, string>, onBranch: string[] = []) {
  const committed = new Map<string, string>();
  const opened: { branch: string; body: string }[] = [];
  const cut: string[] = [];
  const asked: string[] = [];
  const deps = {
    repo: {
      read: (path: string) => {
        asked.push(`read ${path}`);

        return Promise.resolve(files[path] ?? null);
      },
      branchExists: async () => true,
      createBranch: (branch: string, base?: string) => {
        cut.push(`${branch} from ${base}`);

        return Promise.resolve();
      },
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
          onBranch.map((state) => ({ number: 7, state }) as PullRef),
        );
      },
      open: (branch: string, draft: { body: string }) => {
        opened.push({ branch, body: draft.body });

        return Promise.resolve({ number: 8, branch } as never);
      },
    },
  };

  const stale = () => {
    asked.push("stale");

    return Promise.resolve();
  };

  return { deps, committed, opened, cut, asked, stale };
}

describe("settleWorkflowPr and lore-tests.yml", () => {
  it("moves lore-tests.yml in the same pull request as the ingest workflow", async () => {
    const { deps, committed, opened } = scene({
      [LORE_INGEST_WORKFLOW_PATH]: "old",
      [LORE_TESTS_WORKFLOW_PATH]: READS_SECRET,
    });

    const done = await settleWorkflowPr(deps);

    expect({
      done,
      opened: opened.map((pr) => pr.branch),
      files: [...committed.keys()].sort(),
      tests: committed.get(LORE_TESTS_WORKFLOW_PATH),
    }).toEqual({
      done: false,
      opened: [WORKFLOW_PR_BRANCH],
      files: [LORE_INGEST_WORKFLOW_PATH, LORE_TESTS_WORKFLOW_PATH].sort(),
      tests: MOVED,
    });
  });

  it("opens a pull request for lore-tests.yml alone when the repository has no other Lore workflow", async () => {
    const { deps, committed, opened } = scene({
      [LORE_TESTS_WORKFLOW_PATH]: READS_SECRET,
    });

    expect({
      done: await settleWorkflowPr(deps),
      opened: opened.length,
      files: [...committed.keys()],
    }).toEqual({ done: false, opened: 1, files: [LORE_TESTS_WORKFLOW_PATH] });
  });

  it("is not settled by a merged pull request while lore-tests.yml on the default branch still reads the secret, and opens one for that file", async () => {
    const { deps, committed, opened } = scene(
      {
        [LORE_INGEST_WORKFLOW_PATH]: "moved before",
        [LORE_TESTS_WORKFLOW_PATH]: READS_SECRET,
      },
      ["merged"],
    );

    expect({
      done: await settleWorkflowPr(deps),
      opened: opened.length,
      files: [...committed.keys()],
    }).toEqual({ done: false, opened: 1, files: [LORE_TESTS_WORKFLOW_PATH] });
  });

  it("is settled by the merged pull request once lore-tests.yml reads no secret, and for a repository without that file", async () => {
    const withFile = scene(
      {
        [LORE_INGEST_WORKFLOW_PATH]: "moved",
        [LORE_TESTS_WORKFLOW_PATH]: MOVED,
      },
      ["merged"],
    );
    const without = scene({ [LORE_INGEST_WORKFLOW_PATH]: "moved" }, ["merged"]);

    expect({
      withFile: await settleWorkflowPr(withFile.deps),
      without: await settleWorkflowPr(without.deps),
      opened: withFile.opened.length + without.opened.length,
    }).toEqual({ withFile: true, without: true, opened: 0 });
  });

  it("cuts the branch from the default branch again where an earlier pull request left it behind", async () => {
    const { deps, cut } = scene(
      {
        [LORE_INGEST_WORKFLOW_PATH]: "moved before",
        [LORE_TESTS_WORKFLOW_PATH]: READS_SECRET,
      },
      ["merged"],
    );

    await settleWorkflowPr(deps);

    expect(cut).toEqual([`${WORKFLOW_PR_BRANCH} from main`]);
  });

  it("looks only at lore-tests.yml for a row recorded as moved: one read and no listing while it reads no secret, a pull request for that file alone while it does", async () => {
    const reads = scene({
      [LORE_INGEST_WORKFLOW_PATH]: "another form",
      [LORE_TESTS_WORKFLOW_PATH]: READS_SECRET,
    });
    const moved = scene({
      [LORE_INGEST_WORKFLOW_PATH]: "another form",
      [LORE_TESTS_WORKFLOW_PATH]: MOVED,
    });

    expect({
      reads: await settleTestsWorkflow(reads.deps, reads.stale),
      readsFiles: [...reads.committed.keys()],
      moved: await settleTestsWorkflow(moved.deps, moved.stale),
      movedAsked: moved.asked,
    }).toEqual({
      reads: false,
      readsFiles: [LORE_TESTS_WORKFLOW_PATH],
      moved: true,
      movedAsked: [`read ${LORE_TESTS_WORKFLOW_PATH}`],
    });
  });

  it("says the file is stale only once it has read it, and before it asks GitHub for anything else", async () => {
    const reads = scene({ [LORE_TESTS_WORKFLOW_PATH]: READS_SECRET });
    const unread = scene({ [LORE_TESTS_WORKFLOW_PATH]: READS_SECRET });

    unread.deps.repo.read = () => Promise.reject(new Error("read timed out"));
    await settleTestsWorkflow(reads.deps, reads.stale);

    await expect(
      settleTestsWorkflow(unread.deps, unread.stale),
    ).rejects.toThrow("read timed out");
    expect({
      reads: reads.asked.slice(0, 3),
      unread: unread.asked,
    }).toEqual({
      reads: [
        `read ${LORE_TESTS_WORKFLOW_PATH}`,
        "stale",
        "list pull requests",
      ],
      unread: [],
    });
  });

  it("waits for the open pull request of a row recorded as moved, and fails for a file it does not recognise", async () => {
    const waiting = scene({ [LORE_TESTS_WORKFLOW_PATH]: READS_SECRET }, [
      "open",
    ]);
    const manual = scene({ [LORE_TESTS_WORKFLOW_PATH]: NOT_RECOGNISED });

    expect({
      waiting: await settleTestsWorkflow(waiting.deps, waiting.stale),
      opened: waiting.opened.length,
    }).toEqual({ waiting: false, opened: 0 });
    await expect(
      settleTestsWorkflow(manual.deps, manual.stale),
    ).rejects.toThrow(/needs a manual edit/);
  });

  it("leaves a Lore workflow that is already in the identity form out of the pull request", async () => {
    const { deps, committed } = scene({
      [LORE_INGEST_WORKFLOW_PATH]: identityWorkflow(
        LORE_INGEST_WORKFLOW_CONTENT,
      ),
      [LORE_TESTS_WORKFLOW_PATH]: READS_SECRET,
    });

    await settleWorkflowPr(deps);

    expect([...committed.keys()]).toEqual([LORE_TESTS_WORKFLOW_PATH]);
  });

  it("reads lore-tests.yml once for a repository whose pull request has not merged, so what it judges is what it commits", async () => {
    const { deps, asked } = scene({
      [LORE_INGEST_WORKFLOW_PATH]: "old",
      [LORE_TESTS_WORKFLOW_PATH]: READS_SECRET,
    });

    await settleWorkflowPr(deps);

    expect(
      asked.filter((ask) => ask === `read ${LORE_TESTS_WORKFLOW_PATH}`),
    ).toEqual([`read ${LORE_TESTS_WORKFLOW_PATH}`]);
  });

  it("writes a pull request body with the sections the description check Lore installs asks for", async () => {
    const { deps, opened } = scene({
      [LORE_INGEST_WORKFLOW_PATH]: "old",
      [LORE_TESTS_WORKFLOW_PATH]: READS_SECRET,
    });

    await settleWorkflowPr(deps);

    expect(
      ["Why", "What Changed", "Testing"].filter((heading) =>
        sectionIsEmpty(opened[0].body, heading),
      ),
    ).toEqual([]);
    expect(opened[0].body).toContain(LORE_TESTS_WORKFLOW_PATH);
  });
});

describe("settleWorkflowPr refusals for lore-tests.yml", () => {
  it("fails, naming the file and the edit, for a lore-tests.yml it does not recognise, and still opens the pull request for the other workflows without touching that file", async () => {
    const { deps, committed, opened } = scene({
      [LORE_INGEST_WORKFLOW_PATH]: "old",
      [LORE_TESTS_WORKFLOW_PATH]: NOT_RECOGNISED,
    });

    await expect(settleWorkflowPr(deps)).rejects.toThrow(
      /\.github\/workflows\/lore-tests\.yml needs a manual edit: .*permissions are written on one line/,
    );
    expect({
      opened: opened.length,
      files: [...committed.keys()],
    }).toEqual({ opened: 1, files: [LORE_INGEST_WORKFLOW_PATH] });
  });

  it("keeps failing after the other workflows merged, and commits nothing, until a person has edited the file", async () => {
    const stuck = scene(
      {
        [LORE_INGEST_WORKFLOW_PATH]: "moved",
        [LORE_TESTS_WORKFLOW_PATH]: NOT_RECOGNISED,
      },
      ["merged"],
    );

    await expect(settleWorkflowPr(stuck.deps)).rejects.toThrow(
      /needs a manual edit/,
    );
    expect({
      opened: stuck.opened.length,
      committed: stuck.committed.size,
    }).toEqual({ opened: 0, committed: 0 });
  });

  it("commits nothing and waits while a pull request is open on the branch, whatever lore-tests.yml holds", async () => {
    const { deps, committed, opened } = scene(
      { [LORE_TESTS_WORKFLOW_PATH]: NOT_RECOGNISED },
      ["open"],
    );

    expect({
      done: await settleWorkflowPr(deps),
      opened: opened.length,
      committed: committed.size,
    }).toEqual({ done: false, opened: 0, committed: 0 });
  });
});
