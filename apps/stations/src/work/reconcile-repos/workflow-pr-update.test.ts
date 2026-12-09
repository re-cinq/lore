import {
  identityWorkflow,
  ingestWorkflowContent,
  LORE_INGEST_WORKFLOW_PATH,
  TRACE_IMPACT_WORKFLOW_CONTENT,
  TRACE_IMPACT_WORKFLOW_PATH,
} from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  BranchExistsError,
  BranchMovedError,
  type CreateBranchOptions,
} from "@re-cinq/lore-shared/project/lib/github-port.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { describe, expect, it } from "vitest";
import { LORE_TESTS_WORKFLOW_PATH } from "./tests-workflow.js";
import { settleWorkflowPr, WORKFLOW_PR_BRANCH } from "./workflow-pr.js";
import type { WorkflowContext } from "./workflow-plan.js";

const LORE = "lore-app[bot]";
const LORE_HEAD = "sha-lore-left-the-branch-at";
const stale = (text: string) =>
  text.replace(/^# (lore-[a-z-]+-version): \d+/, "# $1: 1");
const TWO_MODE = ingestWorkflowContent("main");
const IDENTITY = identityWorkflow(TWO_MODE);
const TRACE = identityWorkflow(TRACE_IMPACT_WORKFLOW_CONTENT);
const TRACE_V2 = `${stale(TRACE)}env:\n  LORE_INGEST_TOKEN: \${{ secrets.LORE_INGEST_TOKEN }}\n`;
const OLD_TESTS = `name: Lore Tests
permissions:
  contents: read
jobs:
  tests:
    runs-on: ubuntu-latest
    steps:
      - name: Run tests and ingest to Lore
        env:
          LORE_INGEST_TOKEN: \${{ secrets.LORE_INGEST_TOKEN }}
        run: ./lore-code-trace --post
`;

const ALL_OLD_FILES = {
  [LORE_INGEST_WORKFLOW_PATH]: stale(TWO_MODE),
  [LORE_TESTS_WORKFLOW_PATH]: OLD_TESTS,
};

const TOKEN_OFF: WorkflowContext = { mode: "token", movesOn: false };
const MOVING: WorkflowContext = { mode: "identity", movesOn: true };

interface Scene {
  files: Record<string, string>;
  context: WorkflowContext;
  onBranch?: Partial<PullRef>[];
  branchExists?: boolean;
  login?: string | null;
  branchAppearsAfterCheck?: boolean;
  branchHead?: string;
  defaultBranch?: string;
  claim?: boolean;
  onboardingPull?: string;
  onboardingStartedSince?: boolean;
  open?: Partial<PullRef>[];
}

function scene(given: Scene) {
  const did: string[] = [];
  const committed = new Map<string, string>();
  const opened: { title: string; body: string; base?: string }[] = [];
  const base = given.defaultBranch ?? "main";
  const heads = ["sha-main-read", "sha-main-moved"];
  const readAt: string[] = [];
  const cutFrom: (string | undefined)[] = [];
  const deps = {
    repo: {
      deleteBranch: async () => undefined,
      headSha: async () => heads.shift() ?? "sha-main-moved-again",
      readStrict: (path: string, ref: string) => {
        did.push(`read ${path}`);
        readAt.push(ref);

        return Promise.resolve(given.files[path] ?? null);
      },
      branchExists: async () => given.branchExists ?? false,
      createBranch: async (
        branch: string,
        from?: string,
        options?: CreateBranchOptions,
      ) => {
        const appeared = given.branchAppearsAfterCheck === true;

        enforceTrue(
          !(appeared && options?.keepExisting),
          BranchExistsError,
          branch,
        );
        enforceTrue(
          atHead(options, given.branchHead),
          BranchMovedError,
          branch,
        );
        cutFrom.push(options?.baseSha);
        did.push(
          appeared
            ? `DELETE somebody's ${branch}`
            : `cut ${branch} from ${from}`,
        );
      },
      defaultBranch: () => Promise.resolve(base),
      commitFile: (_branch: string, path: string, content: string) => {
        committed.set(path, content);

        return Promise.resolve();
      },
    },
    pulls: {
      list: () => Promise.resolve((given.open ?? []) as PullRef[]),
      listByHead: () => Promise.resolve((given.onBranch ?? []) as PullRef[]),
      open: (branch: string, draft: (typeof opened)[number]) => {
        did.push(`open on ${draft.base}`);
        opened.push(draft);

        return Promise.resolve({ number: 9, branch } as PullRef);
      },
      close: (number: number) => {
        did.push(`close #${number}`);

        return Promise.resolve();
      },
    },
    context: given.context,
    appLogin: () =>
      Promise.resolve(given.login === null ? undefined : (given.login ?? LORE)),
    claimWrite: () => {
      did.push("claim");

      return given.claim ?? true;
    },
    ...(given.onboardingStartedSince === undefined
      ? {}
      : {
          giveWay: async () => {
            did.push("ask onboarding");

            return given.onboardingStartedSince ?? false;
          },
        }),
    onChange: () => void did.push("change"),
    onWait: () => void did.push("wait for the open pull request"),
    onboardingPull: given.onboardingPull,
  };
  const writes = () => did.filter((step) => !step.startsWith("read "));

  return { deps, did, committed, opened, writes, readAt, cutFrom };
}

describe("settleWorkflowPr on a token-mode repository with the moves off (the shared token still in use)", () => {
  it("replaces a stale lore-ingest.yml with the two-mode template naming the repository's default branch, in a pull request titled as a workflow update that never mentions identity tokens", async () => {
    const { deps, did, committed, opened } = scene({
      files: {
        [LORE_INGEST_WORKFLOW_PATH]: stale(TWO_MODE),
        [TRACE_IMPACT_WORKFLOW_PATH]: TRACE_V2,
        [LORE_TESTS_WORKFLOW_PATH]: OLD_TESTS,
      },
      context: TOKEN_OFF,
      defaultBranch: "develop",
    });

    const moved = await settleWorkflowPr(deps);

    expect({
      moved,
      did,
      committed: [...committed.keys()],
      isTwoMode:
        committed.get(LORE_INGEST_WORKFLOW_PATH) ===
        ingestWorkflowContent("develop"),
      title: opened[0].title,
      namesUpdated: opened[0].body.includes(
        `- \`${LORE_INGEST_WORKFLOW_PATH}\`: updated`,
      ),
      mentionsIdentity: /identity/i.test(opened[0].title + opened[0].body),
    }).toEqual({
      moved: true,
      did: [
        `read ${LORE_INGEST_WORKFLOW_PATH}`,
        "change",
        "claim",
        `cut ${WORKFLOW_PR_BRANCH} from develop`,
        "open on develop",
      ],
      committed: [LORE_INGEST_WORKFLOW_PATH],
      isTwoMode: true,
      title: "Update Lore workflows",
      namesUpdated: true,
      mentionsIdentity: false,
    });
  });

  it("touches nothing where lore-ingest.yml is current, though it reads the secret and the other workflows are old", async () => {
    const { deps, writes } = scene({
      files: {
        [LORE_INGEST_WORKFLOW_PATH]: TWO_MODE,
        [TRACE_IMPACT_WORKFLOW_PATH]: TRACE_V2,
        [LORE_TESTS_WORKFLOW_PATH]: OLD_TESTS,
      },
      context: { mode: "identity", movesOn: false },
    });

    expect({ moved: await settleWorkflowPr(deps), writes: writes() }).toEqual({
      moved: true,
      writes: [],
    });
  });
});

describe("settleWorkflowPr on a token-mode repository with the moves on", () => {
  it("updates lore-ingest.yml alone and leaves a stale spec-impact workflow and lore-tests.yml as they are", async () => {
    const { deps, committed, opened } = scene({
      files: {
        [LORE_INGEST_WORKFLOW_PATH]: stale(TWO_MODE),
        [TRACE_IMPACT_WORKFLOW_PATH]: TRACE_V2,
        [LORE_TESTS_WORKFLOW_PATH]: OLD_TESTS,
      },
      context: { mode: "token", movesOn: true },
    });

    await settleWorkflowPr(deps);

    expect({
      committed: [...committed.keys()],
      title: opened[0].title,
    }).toEqual({
      committed: [LORE_INGEST_WORKFLOW_PATH],
      title: "Update Lore workflows",
    });
  });
});

describe("settleWorkflowPr pull request text", () => {
  it("names each path as added, updated or moved, and takes the identity-token title only when a path is moved", async () => {
    const moving = scene({
      files: {
        [LORE_INGEST_WORKFLOW_PATH]: stale(TWO_MODE),
        [LORE_TESTS_WORKFLOW_PATH]: OLD_TESTS,
      },
      context: MOVING,
    });
    const updating = scene({
      files: { [LORE_INGEST_WORKFLOW_PATH]: stale(IDENTITY) },
      context: MOVING,
    });

    await settleWorkflowPr(moving.deps);
    await settleWorkflowPr(updating.deps);

    expect({
      movingTitle: moving.opened[0].title,
      movingPaths: moving.opened[0].body
        .split("\n")
        .filter((line) => line.startsWith("- `")),
      updatingTitle: updating.opened[0].title,
      updatingPaths: updating.opened[0].body
        .split("\n")
        .filter((line) => line.startsWith("- `")),
    }).toEqual({
      movingTitle: "Move Lore workflows onto GitHub identity tokens",
      movingPaths: [
        `- \`${LORE_INGEST_WORKFLOW_PATH}\`: updated and moved onto identity tokens`,
        `- \`${TRACE_IMPACT_WORKFLOW_PATH}\`: added`,
        `- \`${LORE_TESTS_WORKFLOW_PATH}\`: moved onto identity tokens`,
      ],
      updatingTitle: "Update Lore workflows",
      updatingPaths: [
        `- \`${LORE_INGEST_WORKFLOW_PATH}\`: updated`,
        `- \`${TRACE_IMPACT_WORKFLOW_PATH}\`: added`,
      ],
    });
  });

  it("answers that an identity repository is moved while its pull request only updates files that read no secret", async () => {
    const { deps } = scene({
      files: {
        [LORE_INGEST_WORKFLOW_PATH]: stale(IDENTITY),
        [TRACE_IMPACT_WORKFLOW_PATH]: TRACE,
      },
      context: MOVING,
    });

    expect(await settleWorkflowPr(deps)).toBe(true);
  });
});

describe("settleWorkflowPr and whose branch it is", () => {
  const STALE = { [LORE_INGEST_WORKFLOW_PATH]: stale(TWO_MODE) };

  it("fails with the reason and leaves the branch alone when it exists and no pull request of Lore's has it as head", async () => {
    const noPull = scene({
      files: STALE,
      context: TOKEN_OFF,
      branchExists: true,
    });
    const foreign = scene({
      files: STALE,
      context: TOKEN_OFF,
      branchExists: true,
      onBranch: [{ number: 3, state: "open", author: "somebody" }],
    });

    await expect(settleWorkflowPr(noPull.deps)).rejects.toThrow(
      `the branch ${WORKFLOW_PR_BRANCH} exists and no pull request of Lore's has it as head`,
    );
    await expect(settleWorkflowPr(foreign.deps)).rejects.toThrow(
      "it is left alone",
    );
    expect({ noPull: noPull.writes(), foreign: foreign.writes() }).toEqual({
      noPull: ["change"],
      foreign: ["change"],
    });
  });

  it("takes no pull request on the branch for Lore's own while Lore's login cannot be established, or for one that names no author: the repository fails, and nothing is closed, deleted or cut", async () => {
    const OPEN = { number: 3, state: "open", baseBranch: "old" } as const;
    const unknownLogin = scene({
      files: STALE,
      context: TOKEN_OFF,
      branchExists: true,
      login: null,
      onBranch: [{ number: 3, state: "closed", author: "somebody" }],
    });
    const noAuthor = scene({
      files: STALE,
      context: TOKEN_OFF,
      branchExists: true,
      onBranch: [{ ...OPEN }],
    });

    await expect(settleWorkflowPr(unknownLogin.deps)).rejects.toThrow(
      "Lore's own login could not be established",
    );
    await expect(settleWorkflowPr(noAuthor.deps)).rejects.toThrow(
      "it is left alone",
    );
    expect({
      unknownLogin: unknownLogin.writes(),
      noAuthor: noAuthor.writes(),
    }).toEqual({ unknownLogin: ["change"], noAuthor: ["change"] });
  });

  it("waits, writing nothing and failing nothing, while a pull request is open on the branch and Lore's login cannot be established, though that pull request sits on another base", async () => {
    const { deps, writes } = scene({
      files: STALE,
      context: TOKEN_OFF,
      branchExists: true,
      login: null,
      onBranch: [
        { number: 3, state: "open", author: "somebody", baseBranch: "old" },
      ],
    });

    const moved = await settleWorkflowPr(deps);

    expect({ moved, writes: writes() }).toEqual({
      moved: true,
      writes: ["change", "wait for the open pull request"],
    });
  });

  it("leaves a current repository's open pull request on the branch open while Lore's login cannot be established", async () => {
    const { deps, writes } = scene({
      files: { [LORE_INGEST_WORKFLOW_PATH]: TWO_MODE },
      context: TOKEN_OFF,
      login: null,
      onBranch: [{ number: 3, state: "open", author: "somebody" }],
    });

    await settleWorkflowPr(deps);

    expect(writes()).toEqual([]);
  });

  it("fails with the reason and deletes nothing when somebody creates the branch between the check that found none and the cut", async () => {
    const { deps, writes } = scene({
      files: STALE,
      context: TOKEN_OFF,
      branchAppearsAfterCheck: true,
    });

    await expect(settleWorkflowPr(deps)).rejects.toThrow(
      `the branch ${WORKFLOW_PR_BRANCH} exists and no pull request of Lore's has it as head, so it is left alone`,
    );
    expect(writes()).toEqual(["change", "claim"]);
  });

  it("fails with the reason and touches nothing when an open pull request of somebody else's has the branch as head, though an earlier pull request of Lore's had it too", async () => {
    const { deps, writes } = scene({
      files: STALE,
      context: TOKEN_OFF,
      branchExists: true,
      onBranch: [
        { number: 3, state: "closed", author: LORE, headSha: LORE_HEAD },
        { number: 8, state: "open", author: "somebody", headSha: "theirs" },
      ],
    });

    await expect(settleWorkflowPr(deps)).rejects.toThrow(
      `the branch ${WORKFLOW_PR_BRANCH} is the head of an open pull request that is not Lore's (#8), so it is left alone`,
    );
    expect(writes()).toEqual(["change"]);
  });

  it("fails with the reason and deletes nothing when the branch no longer ends at the commit Lore's newest pull request left it at, or that pull request names no commit", async () => {
    const moved = scene({
      files: STALE,
      context: TOKEN_OFF,
      branchExists: true,
      branchHead: "sha-somebody-pushed",
      onBranch: [
        { number: 2, state: "merged", author: LORE, headSha: "sha-older" },
        { number: 3, state: "closed", author: LORE, headSha: LORE_HEAD },
      ],
    });
    const noCommit = scene({
      files: STALE,
      context: TOKEN_OFF,
      branchExists: true,
      onBranch: [{ number: 3, state: "closed", author: LORE }],
    });

    await expect(settleWorkflowPr(moved.deps)).rejects.toThrow(
      `the branch ${WORKFLOW_PR_BRANCH} no longer ends at the commit Lore's pull request #3 left it at, so it is left alone`,
    );
    await expect(settleWorkflowPr(noCommit.deps)).rejects.toThrow(
      "it is left alone",
    );
    expect({ moved: moved.writes(), noCommit: noCommit.writes() }).toEqual({
      moved: ["change", "claim"],
      noCommit: ["change"],
    });
  });

  it("reads every workflow at the commit the default branch ended at when the run began and cuts the branch from that commit, though the default branch has moved by the cut", async () => {
    const fresh = scene({ files: ALL_OLD_FILES, context: MOVING });
    const recut = scene({
      files: ALL_OLD_FILES,
      context: MOVING,
      branchExists: true,
      onBranch: [
        { number: 3, state: "closed", author: LORE, headSha: LORE_HEAD },
      ],
    });

    await settleWorkflowPr(fresh.deps);
    await settleWorkflowPr(recut.deps);

    expect({
      readAt: [...new Set([...fresh.readAt, ...recut.readAt])],
      reads: fresh.readAt.length,
      cutFrom: [fresh.cutFrom, recut.cutFrom],
    }).toEqual({
      readAt: ["sha-main-read"],
      reads: 3,
      cutFrom: [["sha-main-read"], ["sha-main-read"]],
    });
  });

  it("cuts the branch again when a pull request Lore opened had it as head, merged or closed, and when the branch does not exist", async () => {
    const cuts = [];

    for (const onBranch of [
      [{ number: 3, state: "merged", author: LORE, headSha: LORE_HEAD }],
      [{ number: 3, state: "closed", author: LORE, headSha: LORE_HEAD }],
    ] as Partial<PullRef>[][]) {
      const { deps, writes } = scene({
        files: STALE,
        context: TOKEN_OFF,
        branchExists: true,
        onBranch,
      });

      await settleWorkflowPr(deps);
      cuts.push(writes());
    }
    const missing = scene({ files: STALE, context: TOKEN_OFF });

    await settleWorkflowPr(missing.deps);

    const cut = [
      "change",
      "claim",
      `cut ${WORKFLOW_PR_BRANCH} from main`,
      "open on main",
    ];

    expect([...cuts, missing.writes()]).toEqual([cut, cut, cut]);
  });
});

describe("settleWorkflowPr and its own open pull request", () => {
  const OPEN = {
    number: 5,
    state: "open",
    author: LORE,
    headSha: LORE_HEAD,
    baseBranch: "main",
  };

  it("changes nothing while its pull request is open on the default branch", async () => {
    const { deps, writes } = scene({
      files: { [LORE_INGEST_WORKFLOW_PATH]: stale(TWO_MODE) },
      context: TOKEN_OFF,
      branchExists: true,
      onBranch: [OPEN as PullRef],
    });

    await settleWorkflowPr(deps);

    expect(writes()).toEqual(["change"]);
  });

  it("closes its pull request, without claiming a write, once the default branch holds the files in their current form", async () => {
    const { deps, writes } = scene({
      files: { [LORE_INGEST_WORKFLOW_PATH]: TWO_MODE },
      context: TOKEN_OFF,
      branchExists: true,
      onBranch: [OPEN as PullRef],
    });

    expect({ moved: await settleWorkflowPr(deps), writes: writes() }).toEqual({
      moved: true,
      writes: ["close #5"],
    });
  });

  it("leaves another author's open pull request on the branch open when the files are current", async () => {
    const { deps, writes } = scene({
      files: { [LORE_INGEST_WORKFLOW_PATH]: TWO_MODE },
      context: TOKEN_OFF,
      branchExists: true,
      onBranch: [{ ...OPEN, author: "somebody" } as PullRef],
    });

    await settleWorkflowPr(deps);

    expect(writes()).toEqual([]);
  });

  it("closes a pull request whose base is no longer the default branch and opens it again on the new base", async () => {
    const { deps, writes, committed } = scene({
      files: { [LORE_INGEST_WORKFLOW_PATH]: stale(TWO_MODE) },
      context: TOKEN_OFF,
      branchExists: true,
      onBranch: [OPEN as PullRef],
      defaultBranch: "trunk",
    });

    await settleWorkflowPr(deps);

    expect({
      writes: writes(),
      namesTrunk:
        committed.get(LORE_INGEST_WORKFLOW_PATH) ===
        ingestWorkflowContent("trunk"),
    }).toEqual({
      writes: [
        "change",
        "claim",
        "close #5",
        `cut ${WORKFLOW_PR_BRANCH} from trunk`,
        "open on trunk",
      ],
      namesTrunk: true,
    });
  });
});

describe("settleWorkflowPr and the writes a pass has left", () => {
  it("writes nothing, and closes nothing, when the pass refuses the write", async () => {
    const fresh = scene({
      files: { [LORE_INGEST_WORKFLOW_PATH]: stale(TWO_MODE) },
      context: TOKEN_OFF,
      claim: false,
    });
    const renamed = scene({
      files: { [LORE_INGEST_WORKFLOW_PATH]: stale(TWO_MODE) },
      context: TOKEN_OFF,
      claim: false,
      onBranch: [
        {
          number: 5,
          state: "open",
          author: LORE,
          headSha: LORE_HEAD,
          baseBranch: "old",
        },
      ],
    });

    await settleWorkflowPr(fresh.deps);
    await settleWorkflowPr(renamed.deps);

    expect({ fresh: fresh.writes(), renamed: renamed.writes() }).toEqual({
      fresh: ["change", "claim"],
      renamed: ["change", "claim"],
    });
  });

  it("claims no write for a repository whose files are current", async () => {
    const { deps, writes } = scene({
      files: { [LORE_INGEST_WORKFLOW_PATH]: TWO_MODE },
      context: TOKEN_OFF,
    });

    await settleWorkflowPr(deps);

    expect(writes()).toEqual([]);
  });
});

describe("settleWorkflowPr gives way to Update setup", () => {
  const ONBOARDING = "https://github.com/o/a/pull/41";
  const STALE = { [LORE_INGEST_WORKFLOW_PATH]: stale(TWO_MODE) };

  it("opens nothing while the pull request of the repository's re-onboarding is open, and opens its own once that one is closed", async () => {
    const open = scene({
      files: STALE,
      context: TOKEN_OFF,
      onboardingPull: ONBOARDING,
      open: [{ number: 41, url: ONBOARDING, state: "open" }],
    });
    const closed = scene({
      files: STALE,
      context: TOKEN_OFF,
      onboardingPull: ONBOARDING,
    });

    await settleWorkflowPr(open.deps);
    await settleWorkflowPr(closed.deps);

    expect({ open: open.writes(), closed: closed.writes() }).toEqual({
      open: ["change"],
      closed: [
        "change",
        "claim",
        `cut ${WORKFLOW_PR_BRANCH} from main`,
        "open on main",
      ],
    });
  });

  it("asks once more immediately before its first write, and cuts, commits, opens and closes nothing when an onboarding started since the step first looked", async () => {
    const stale = scene({
      files: STALE,
      context: TOKEN_OFF,
      onboardingStartedSince: true,
    });
    const current = scene({
      files: { [LORE_INGEST_WORKFLOW_PATH]: TWO_MODE },
      context: TOKEN_OFF,
      onboardingStartedSince: true,
      onBranch: [
        { number: 5, state: "open", author: LORE, headSha: LORE_HEAD },
      ],
    });

    const none = scene({
      files: STALE,
      context: TOKEN_OFF,
      onboardingStartedSince: false,
    });

    await settleWorkflowPr(stale.deps);
    await settleWorkflowPr(current.deps);
    await settleWorkflowPr(none.deps);

    expect({
      stale: stale.writes(),
      current: current.writes(),
      none: none.writes(),
    }).toEqual({
      stale: ["change", "ask onboarding"],
      current: ["ask onboarding"],
      none: [
        "change",
        "ask onboarding",
        "claim",
        `cut ${WORKFLOW_PR_BRANCH} from main`,
        "open on main",
      ],
    });
  });
});

function atHead(
  options: CreateBranchOptions | undefined,
  branchHead = LORE_HEAD,
): boolean {
  return !options?.onlyIfHead || options.onlyIfHead === branchHead;
}
