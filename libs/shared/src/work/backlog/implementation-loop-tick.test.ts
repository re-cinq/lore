import { describe, expect, it } from "vitest";
import { enforceTrue } from "../../lib/enforce.js";
import {
  planRun,
  recordedPlanFloor,
} from "../../outbound/floor/recorded-plan-floor.js";
import type { IssueRef } from "../../outbound/project/lib/github-port.js";
import { openFloorTicketRuns } from "./floor-loop.js";
import {
  createImplementationLoopTickHandler,
  type LoopTickDeps,
  type StartedTicket,
} from "./implementation-loop-tick.js";

const issue = (number: number, labels: string[]): IssueRef => ({
  repo: "acme/widgets",
  number,
  title: `Ticket ${number}`,
  state: "open",
  labels,
  url: `https://gh/acme/widgets/issues/${number}`,
  createdAt: "2026-08-01T00:00:00Z",
});

function deps(overrides: Partial<LoopTickDeps> = {}) {
  const minted: Array<Record<string, unknown>> = [];
  const columns: Array<Record<string, unknown>> = [];
  const started: StartedTicket[] = [];
  const base: LoopTickDeps = {
    started: async (ticket) => {
      started.push(ticket);
    },
    listRepos: async () => ["acme/widgets"],
    rawSettings: async () => ({ implementation_loop: { enabled: true } }),
    isOnboarded: async () => true,
    countOpenTicketRuns: async () => 0,
    activeTaskByIssue: async () => null,
    listIssues: async () => [issue(7, ["priority:high"])],
    createTask: async (input) => {
      minted.push(input as unknown as Record<string, unknown>);

      return { task_id: "task-1" };
    },
    setTaskColumns: async (_taskId, cols) => {
      columns.push(cols);
    },
    branchExists: async () => false,
    branchMerged: async () => undefined,
    openPrForBranch: async () => null,
    openBlockers: async () => [],
  };

  return { deps: { ...base, ...overrides }, minted, columns, started };
}

function floorWithTicketRunsOnPageTwo() {
  const loopRun = (id: string, backlog: string) =>
    planRun({
      id,
      lineId: "implementation-loop",
      startItems: { backlog: { kind: "value", ref: backlog, by: "lore" } },
    });
  const upkeep = Array.from({ length: 50 }, (_, index) =>
    loopRun(`run-upkeep-${index}`, `upkeep-${index}`),
  );

  return recordedPlanFloor({
    runs: [
      ...upkeep,
      loopRun("run-3", "ticket-3"),
      loopRun("run-5", "ticket-5"),
    ],
    runsPerPage: 50,
  }).floor;
}

async function loggedLines(run: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const orig = console.log;

  console.log = (msg: string) => void lines.push(String(msg));

  try {
    await run();
  } finally {
    console.log = orig;
  }

  return lines;
}

describe("createImplementationLoopTickHandler", () => {
  it("mints an implementation-loop task for the top-priority issue", async () => {
    const d = deps();

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.minted).toEqual([
      {
        description: "Ticket 7",
        taskType: "implementation-loop",
        targetRepo: "acme/widgets",
        createdBy: "implementation-loop",
        contextBundle: {
          github_issue_number: 7,
          github_issue_url: "https://gh/acme/widgets/issues/7",
          branch: "lore/implementation-loop/issue-7",
        },
      },
    ]);
    expect(d.columns).toEqual([
      { issue_number: 7, issue_url: "https://gh/acme/widgets/issues/7" },
    ]);
  });

  it("mints the description with the issue body under the title", async () => {
    const d = deps({
      listIssues: async () => [
        {
          ...issue(7, ["priority:high"]),
          body: "248 links across 23 specs don't resolve.",
        },
      ],
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.minted[0]).toMatchObject({
      description: "Ticket 7\n\n248 links across 23 specs don't resolve.",
    });
  });

  it("does nothing for a repo whose toggle is off", async () => {
    const d = deps({ rawSettings: async () => ({}) });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.minted).toEqual([]);
  });

  it("starts nothing for a repo with 1 open ticket run when max_parallel is absent", async () => {
    const d = deps({ countOpenTicketRuns: async () => 1 });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.minted).toEqual([]);
  });

  it("starts 2 runs, for tickets 7 and 9, in a repo with 1 of 3 open when max_parallel is 3 and 3 tickets wait", async () => {
    const d = deps({
      countOpenTicketRuns: async () => 1,
      rawSettings: async () => ({
        implementation_loop: { enabled: true, max_parallel: 3 },
      }),
      listIssues: async () => [
        issue(7, ["priority:high"]),
        issue(9, ["priority:medium"]),
        issue(11, ["priority:low"]),
      ],
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.started.map(({ issue: { number } }) => number)).toEqual([7, 9]);
  });

  it("starts nothing for a repo with 2 open ticket runs when max_parallel is 2", async () => {
    const d = deps({
      countOpenTicketRuns: async () => 2,
      rawSettings: async () => ({
        implementation_loop: { enabled: true, max_parallel: 2 },
      }),
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.started).toEqual([]);
  });

  it("starts nothing when max_parallel is 2 and the 2 open ticket runs sit on page two, behind 50 upkeep runs", async () => {
    const floor = floorWithTicketRunsOnPageTwo();
    const d = deps({
      countOpenTicketRuns: async (repo) =>
        (await openFloorTicketRuns(floor, repo)).length,
      rawSettings: async () => ({
        implementation_loop: { enabled: true, max_parallel: 2 },
      }),
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.started).toEqual([]);
  });

  it("starts ticket 9 and 13 when max_parallel is 2, walking past ticket 7 whose task is active and ticket 11 whose blocker 4 is open", async () => {
    const d = deps({
      rawSettings: async () => ({
        implementation_loop: { enabled: true, max_parallel: 2 },
      }),
      listIssues: async () => [
        issue(7, ["priority:high"]),
        { ...issue(11, ["priority:high"]), blockedByCount: 1 },
        issue(9, ["priority:medium"]),
        issue(13, ["priority:low"]),
      ],
      activeTaskByIssue: async (_repo, number) =>
        number === 7 ? { id: "task-0", status: "running" } : null,
      openBlockers: async () => [4],
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.started.map(({ issue: { number } }) => number)).toEqual([9, 13]);
  });

  it("starts nothing while the implementation loop is paused, with 0 runs open and max_parallel 3", async () => {
    const d = deps({
      rawSettings: async () => ({
        implementation_loop: { enabled: true, max_parallel: 3 },
        loop_pauses: {
          implementation: {
            reason: "model credit ran out",
            run_id: "run-1",
            at: "2026-11-20T00:00:00Z",
            until: null,
          },
        },
      }),
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.started).toEqual([]);
  });

  it("skips the pick while its task is still active (mint-to-run gap)", async () => {
    const d = deps({
      activeTaskByIssue: async () => ({ id: "task-0", status: "queued" }),
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.minted).toEqual([]);
  });

  it("leaves an empty backlog alone — no task minted", async () => {
    const d = deps({ listIssues: async () => [issue(7, ["bug"])] });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.minted).toEqual([]);
  });

  it("scopes to the event's repo when params carry one", async () => {
    const asked: string[] = [];
    const d = deps({
      listRepos: async () => ["acme/widgets", "acme/other"],
      rawSettings: async (repo) => {
        asked.push(repo);

        return { implementation_loop: { enabled: true } };
      },
      listIssues: async () => [],
    });

    await createImplementationLoopTickHandler(d.deps)({ repo: "acme/other" });

    expect(asked).toEqual(["acme/other"]);
  });

  it("keeps ticking other repos when one repo throws", async () => {
    const d = deps({
      listRepos: async () => ["acme/broken", "acme/widgets"],
      rawSettings: async (repo) => {
        enforceTrue(repo !== "acme/broken", Error, "db down");

        return { implementation_loop: { enabled: true } };
      },
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.minted).toHaveLength(1);
  });
});

describe("the ticket's branch", () => {
  it("is named after the issue, so a re-pick finds the work already pushed", async () => {
    const d = deps();

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.minted[0].contextBundle).toMatchObject({
      branch: "lore/implementation-loop/issue-7",
    });
  });

  it("hands no pull request to started when no branch exists yet", async () => {
    const d = deps();

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.started[0].openPr).toBeNull();
  });

  it("hands pull request 77 to started when the branch is being resumed", async () => {
    const d = deps({
      branchExists: async () => true,
      openPrForBranch: async () => ({
        number: 77,
        url: "https://gh/acme/widgets/pull/77",
      }),
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.started[0].openPr).toEqual({
      number: 77,
      url: "https://gh/acme/widgets/pull/77",
    });
  });

  it("seeds no resume args for a blocked ticket even when its branch survives", async () => {
    const d = deps({
      listIssues: async () => [issue(7, ["priority:high", "lore:blocked"])],
      branchExists: async () => true,
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.minted).toEqual([]);
  });

  it("asks GitHub for the branch it is about to mint, not some other one", async () => {
    const asked: string[] = [];
    const d = deps({
      branchExists: async (_repo, branch) => {
        asked.push(branch);

        return false;
      },
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(asked).toEqual(["lore/implementation-loop/issue-7"]);
  });

  it("starts fresh when the branch is merged into base — the resumed run would push nothing new", async () => {
    const d = deps({
      branchExists: async () => true,
      branchMerged: async () => true,
      openPrForBranch: async () => null,
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.minted[0].contextBundle).not.toMatchObject({
      line_args: { resumed_from_branch: true },
    });
  });
});

describe("a guarded head does not freeze the queue", () => {
  const twoTickets = async () => [
    issue(5, ["priority:medium"]),
    issue(9, ["priority:medium"]),
  ];

  it("skips #5 while its completed task's pull request 77 is still open and picks #9", async () => {
    const d = deps({
      listIssues: twoTickets,
      activeTaskByIssue: async (_repo, n) =>
        n === 5 ? { id: "done-task", status: "completed" } : null,
      openPrForBranch: async (_repo, branch) =>
        branch === "lore/implementation-loop/issue-5"
          ? { number: 77, url: "https://gh/acme/widgets/pull/77" }
          : null,
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.minted).toMatchObject([
      { contextBundle: { github_issue_number: 9 } },
    ]);
  });

  it("picks #302 when its only task is completed and its branch has no open pull request", async () => {
    const d = deps({
      listIssues: async () => [issue(302, ["priority:high"])],
      activeTaskByIssue: async () => ({ id: "6e5db2fc", status: "completed" }),
      openPrForBranch: async () => null,
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.minted).toMatchObject([
      { contextBundle: { github_issue_number: 302 } },
    ]);
  });

  it("says why when every eligible ticket is guarded, instead of exiting silently", async () => {
    const lines = await loggedLines(async () => {
      const d = deps({
        listIssues: twoTickets,
        activeTaskByIssue: async () => ({ id: "t", status: "running" }),
      });

      await createImplementationLoopTickHandler(d.deps)({});
      expect(d.minted).toEqual([]);
    });

    expect(lines.filter((l) => l.includes("[implementation-loop]"))).toEqual([
      "[implementation-loop] acme/widgets: no pick — 2 eligible ticket(s), all awaiting an earlier task (#5, #9)",
    ]);
  });

  it("stays silent about an empty backlog — a normal state, not a stall", async () => {
    const lines = await loggedLines(async () => {
      const d = deps({ listIssues: async () => [] });

      await createImplementationLoopTickHandler(d.deps)({});
    });

    expect(lines.filter((l) => l.includes("no pick"))).toEqual([]);
  });
});

describe("a repo whose loop is on but whose onboarding has not merged", () => {
  it("picks nothing and says why, instead of being skipped in silence", async () => {
    const lines = await loggedLines(async () => {
      const d = deps({ isOnboarded: async () => false });

      await createImplementationLoopTickHandler(d.deps)({});
      expect(d.minted).toEqual([]);
    });

    expect(lines.filter((l) => l.includes("[implementation-loop]"))).toEqual([
      "[implementation-loop] acme/widgets: loop enabled but the repo is not onboarded — its onboarding PR has not merged, so no ticket is picked",
    ]);
  });
});

describe("a ticket whose text is too long for a task description", () => {
  const longTextHead = async () => [
    { ...issue(5, ["priority:medium"]), body: "x".repeat(32_000) },
    issue(9, ["priority:medium"]),
  ];

  it("walks past #5 with 32000 chars of body text and picks #9, logging why #5 was skipped", async () => {
    const lines = await loggedLines(async () => {
      const d = deps({ listIssues: longTextHead });

      await createImplementationLoopTickHandler(d.deps)({});
      expect(d.minted).toMatchObject([
        { contextBundle: { github_issue_number: 9 } },
      ]);
    });

    expect(lines.filter((l) => l.includes("text too long"))).toEqual([
      "[implementation-loop] acme/widgets: skipped #5 — ticket text too long: its title and body exceed the 32000-char task description limit",
    ]);
  });
});

describe("a ticket whose blockers are still open", () => {
  const blockedHead = async () => [
    { ...issue(5, ["priority:medium"]), blockedByCount: 2 },
    issue(9, ["priority:medium"]),
  ];

  it("walks past #5 blocked by open #39 and #154 and picks #9, logging what #5 waits on", async () => {
    const lines = await loggedLines(async () => {
      const d = deps({
        listIssues: blockedHead,
        openBlockers: async () => [39, 154],
      });

      await createImplementationLoopTickHandler(d.deps)({});
      expect(d.minted).toMatchObject([
        { contextBundle: { github_issue_number: 9 } },
      ]);
    });

    expect(lines.filter((l) => l.includes("waits on"))).toEqual([
      "[implementation-loop] acme/widgets: skipped #5 — waits on open blocker(s) #39, #154",
    ]);
  });

  it("picks #5 once every blocker it links is closed", async () => {
    const d = deps({ listIssues: blockedHead, openBlockers: async () => [] });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.minted).toMatchObject([
      { contextBundle: { github_issue_number: 5 } },
    ]);
  });

  it("asks GitHub for blockers only of a ticket that links any", async () => {
    const asked: number[] = [];
    const d = deps({
      listIssues: blockedHead,
      openBlockers: async (_repo, n) => {
        asked.push(n);

        return [39];
      },
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(asked).toEqual([5]);
  });

  it("hands the minted task, its branch, issue 7 and the ticket text to started", async () => {
    const d = deps();

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.started).toEqual([
      {
        repo: "acme/widgets",
        taskId: "task-1",
        branch: "lore/implementation-loop/issue-7",
        issue: issue(7, ["priority:high"]),
        description: "Ticket 7",
        openPr: null,
      },
    ]);
  });

  it("starts nothing when no ticket is picked", async () => {
    const d = deps({ listIssues: async () => [] });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.started).toEqual([]);
  });

  it("uses backlog_ranking criteria from repo settings when ordering", async () => {
    const d = deps({
      listIssues: async () => [
        { ...issue(1, ["priority:high"]), unblocksCount: 0 },
        { ...issue(2, ["priority:high"]), unblocksCount: 2 },
      ],
      rawSettings: async () => ({
        implementation_loop: { enabled: true },
        backlog_ranking: { criteria: ["unblocks", "priority", "age"] },
      }),
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.started[0]?.issue.number).toBe(2);
  });
});

describe("createImplementationLoopTickHandler resuming a ticket whose pull request is open", () => {
  const PR_77 = { number: 77, url: "https://gh/acme/widgets/pull/77" };
  const resumedWithReadyPr = () =>
    deps({
      branchExists: async () => true,
      openPrForBranch: async () => ({ ...PR_77, draft: false }),
    });
  const resumedWithDraftPr = () =>
    deps({
      branchExists: async () => true,
      openPrForBranch: async () => ({ ...PR_77, draft: true }),
    });

  it("continues at sync-pr when pull request 77 is ready for review, so the definition of done is not judged again on finished work", async () => {
    const d = resumedWithReadyPr();

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.started[0].entry).toBe("sync-pr");
  });

  it("continues at the line's entry when pull request 77 is still a draft", async () => {
    const d = resumedWithDraftPr();

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.started[0].entry).toBeUndefined();
  });
});

describe("one tick walks the backlog once", () => {
  const blocked = (number: number): IssueRef => ({
    ...issue(number, ["priority:high"]),
    blockedByCount: 1,
  });
  const awaitingReview = [21, 23];
  const guardedAhead = () => [
    blocked(11),
    blocked(13),
    blocked(15),
    ...awaitingReview.map((n) => issue(n, ["priority:high"])),
    issue(31, ["priority:low"]),
    issue(33, ["priority:low"]),
    issue(35, ["priority:low"]),
  ];

  function countingDeps(maxParallel: number, backlog: IssueRef[]) {
    const lookups: string[] = [];
    const d = deps({
      rawSettings: async () => ({
        implementation_loop: { enabled: true, max_parallel: maxParallel },
      }),
      listIssues: async () => backlog,
      openBlockers: async (_repo, n) => {
        lookups.push(`blockers of #${n}`);

        return [4];
      },
      activeTaskByIssue: async (_repo, n) =>
        awaitingReview.includes(n)
          ? { id: `t-${n}`, status: "completed" }
          : null,
      openPrForBranch: async (_repo, branch) => {
        lookups.push(`pull request on ${branch}`);

        return awaitingReview.some((n) => branch.endsWith(`issue-${n}`))
          ? { number: 77, url: "https://gh/acme/widgets/pull/77" }
          : null;
      },
    });

    return { ...d, lookups };
  }

  const guardLookups = (lookups: string[]) =>
    lookups.filter((l) => !/issue-3\d$/.test(l));

  it("asks GitHub 5 times about the 5 guarded tickets ahead of tickets 31, 33 and 35 when max_parallel is 5, once per ticket and not once per free slot", async () => {
    const d = countingDeps(5, guardedAhead());

    await createImplementationLoopTickHandler(d.deps)({});

    expect(guardLookups(d.lookups)).toEqual([
      "blockers of #11",
      "blockers of #13",
      "blockers of #15",
      "pull request on lore/implementation-loop/issue-21",
      "pull request on lore/implementation-loop/issue-23",
    ]);
    expect(d.started.map(({ issue: { number } }) => number)).toEqual([
      31, 33, 35,
    ]);
  });

  it("asks GitHub as often with 5 free slots as with 1 about the same 5 guarded tickets", async () => {
    const one = countingDeps(1, guardedAhead());
    const five = countingDeps(5, guardedAhead());

    await createImplementationLoopTickHandler(one.deps)({});
    await createImplementationLoopTickHandler(five.deps)({});

    expect(guardLookups(five.lookups)).toEqual(guardLookups(one.lookups));
  });

  it("logs that #11 waits on its blocker once a tick, not once per free slot, when max_parallel is 3", async () => {
    const lines = await loggedLines(async () => {
      const d = countingDeps(3, guardedAhead());

      await createImplementationLoopTickHandler(d.deps)({});
    });

    expect(lines.filter((l) => l.includes("skipped #11"))).toEqual([
      "[implementation-loop] acme/widgets: skipped #11 — waits on open blocker(s) #4",
    ]);
  });

  it("names the 2 guarded tickets once when max_parallel is 3 and no ticket can start", async () => {
    const lines = await loggedLines(async () => {
      const d = countingDeps(3, [
        issue(21, ["priority:high"]),
        issue(23, ["priority:high"]),
      ]);

      await createImplementationLoopTickHandler(d.deps)({});
    });

    expect(lines.filter((l) => l.includes("no pick"))).toEqual([
      "[implementation-loop] acme/widgets: no pick — 2 eligible ticket(s), all awaiting an earlier task (#21, #23)",
    ]);
  });

  it("tries no second start after ticket 7's start throws, when max_parallel is 3 and ticket 9 waits", async () => {
    const attempts: number[] = [];
    const d = deps({
      rawSettings: async () => ({
        implementation_loop: { enabled: true, max_parallel: 3 },
      }),
      listIssues: async () => [
        issue(7, ["priority:high"]),
        issue(9, ["priority:medium"]),
      ],
      createTask: async (input) => {
        attempts.push(Number(input.contextBundle.github_issue_number));
        enforceTrue(attempts.length > 1, Error, "task table down");

        return { task_id: "task-2" };
      },
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(attempts).toEqual([7]);
    expect(d.started).toEqual([]);
  });

  it("starts ticket 7 once when the issue list holds it twice and max_parallel is 3", async () => {
    const d = deps({
      rawSettings: async () => ({
        implementation_loop: { enabled: true, max_parallel: 3 },
      }),
      listIssues: async () => [
        issue(7, ["priority:high"]),
        issue(9, ["priority:medium"]),
        issue(7, ["priority:high"]),
      ],
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.started.map(({ issue: { number } }) => number)).toEqual([7, 9]);
  });
});
