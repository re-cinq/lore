import { describe, expect, it } from "vitest";
import { enforceTrue } from "../../lib/enforce.js";
import {
  planRun,
  recordedPlanFloor,
} from "../../outbound/floor/recorded-plan-floor.js";
import type { IssueRef } from "../../outbound/project/lib/github-port.js";
import { FloorRuns } from "../../outbound/project/runs/runs.js";
import { openFloorTicketRuns, ticketRunIssue } from "./floor-loop.js";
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
    openTicketRunIssues: async () => [],
    openTicketPrIssues: async () => [],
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
    getIssue: async () => null,
    issueEvents: async () => [],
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
    const d = deps({ openTicketRunIssues: async () => [3] });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.minted).toEqual([]);
  });

  it("starts 2 runs, for tickets 7 and 9, in a repo with 1 of 3 open when max_parallel is 3 and 3 tickets wait", async () => {
    const d = deps({
      openTicketRunIssues: async () => [3],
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
      openTicketRunIssues: async () => [3, 5],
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
      openTicketRunIssues: async (repo) =>
        (await openFloorTicketRuns(new FloorRuns(repo, floor))).map(
          ticketRunIssue,
        ),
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
    const d = deps({
      issueEvents: async () => [
        {
          event: "labeled",
          label: "lore",
          createdAt: "2026-08-01T00:00:00Z",
          actorId: 4242,
          actorIsBot: false,
        },
      ],
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(d.started).toEqual([
      {
        repo: "acme/widgets",
        taskId: "task-1",
        branch: "lore/implementation-loop/issue-7",
        issue: issue(7, ["priority:high"]),
        description: "Ticket 7",
        openPr: null,
        ownerId: 4242,
      },
    ]);
  });

  it("mints no task for issue 7 when GitHub cannot list its events", async () => {
    const d = deps({
      issueEvents: async () => {
        throw new Error("GitHub answered 502");
      },
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect({ minted: d.minted, started: d.started }).toEqual({
      minted: [],
      started: [],
    });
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

describe("implementation_loop.max_open_prs caps the open ticket pull requests", () => {
  const backlog = async () => [
    issue(21, ["priority:high"]),
    issue(23, ["priority:medium"]),
    issue(25, ["priority:low"]),
  ];

  function cappedDeps(maxOpenPrs: number | null, more: Partial<LoopTickDeps>) {
    const prReads: string[] = [];
    const d = deps({
      rawSettings: async () => ({
        implementation_loop: {
          enabled: true,
          max_parallel: 5,
          max_open_prs: maxOpenPrs,
        },
      }),
      listIssues: backlog,
      ...more,
    });
    const openTicketPrIssues = d.deps.openTicketPrIssues;

    d.deps.openTicketPrIssues = async (repo) => {
      prReads.push(repo);

      return openTicketPrIssues(repo);
    };

    return { ...d, prReads };
  }

  const startedIssues = (started: StartedTicket[]) =>
    started.map(({ issue: { number } }) => number);

  it("starts nothing and logs one line when max_open_prs is 3 and the pull requests of tickets 5, 7 and 9 are open", async () => {
    const d = cappedDeps(3, { openTicketPrIssues: async () => [5, 7, 9] });

    const lines = await loggedLines(() =>
      createImplementationLoopTickHandler(d.deps)({}),
    );

    expect(d.started).toEqual([]);
    expect(lines).toEqual([
      "[implementation-loop] acme/widgets: starts nothing — 3 ticket pull request(s) or run(s) without one are open, max_open_prs is 3",
    ]);
  });

  it("starts only ticket 21 when max_open_prs is 3, max_parallel 5, and the pull requests of tickets 5 and 7 are open", async () => {
    const d = cappedDeps(3, { openTicketPrIssues: async () => [5, 7] });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(startedIssues(d.started)).toEqual([21]);
  });

  it("starts only ticket 21 when max_open_prs is 3, the pull request of ticket 5 is open and the run of ticket 9 has none yet", async () => {
    const d = cappedDeps(3, {
      openTicketPrIssues: async () => [5],
      openTicketRunIssues: async () => [9],
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(startedIssues(d.started)).toEqual([21]);
  });

  it("starts tickets 21 and 23 when max_open_prs is 3 and ticket 5's run works on its own open pull request", async () => {
    const d = cappedDeps(3, {
      openTicketPrIssues: async () => [5],
      openTicketRunIssues: async () => [5],
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(startedIssues(d.started)).toEqual([21, 23]);
  });

  it("starts nothing and says why when the open pull requests cannot be read and max_open_prs is 3", async () => {
    const d = cappedDeps(3, {
      openTicketPrIssues: async () => {
        throw new Error("GitHub 502");
      },
    });

    const lines = await loggedLines(() =>
      createImplementationLoopTickHandler(d.deps)({}),
    );

    expect(d.started).toEqual([]);
    expect(lines).toEqual([
      "[implementation-loop] acme/widgets: starts nothing — the open pull requests could not be read for max_open_prs (GitHub 502)",
    ]);
  });

  it("starts tickets 21, 23 and 25 with max_parallel 5 when max_open_prs is null, the default cap of 20, beside 4 open ticket pull requests", async () => {
    const d = cappedDeps(null, {
      openTicketPrIssues: async () => [5, 7, 9, 11],
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(startedIssues(d.started)).toEqual([21, 23, 25]);
    expect(d.prReads).toEqual(["acme/widgets"]);
  });

  it("reads no pull requests when max_parallel 1 is already taken by ticket 9's run and max_open_prs is 3", async () => {
    const d = cappedDeps(3, {
      openTicketRunIssues: async () => [9],
      rawSettings: async () => ({
        implementation_loop: {
          enabled: true,
          max_parallel: 1,
          max_open_prs: 3,
        },
      }),
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect({ started: d.started, prReads: d.prReads }).toEqual({
      started: [],
      prReads: [],
    });
  });

  it("resumes ticket 7 on its open draft pull request 70 when max_open_prs is 1 and its task failed, since its own pull request already counts", async () => {
    const d = cappedDeps(1, {
      openTicketPrIssues: async () => [7],
      listIssues: async () => [
        issue(7, ["priority:high"]),
        issue(9, ["priority:medium"]),
      ],
      branchExists: async () => true,
      openPrForBranch: async (_repo, branch) =>
        branch.endsWith("issue-7")
          ? { number: 70, url: "https://gh/acme/widgets/pull/70" }
          : null,
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(
      d.started.map(({ issue: { number }, openPr }) => [
        number,
        openPr?.number,
      ]),
    ).toEqual([[7, 70]]);
  });

  it("starts nothing for new ticket 9 when max_open_prs is 1 and the pull request of ticket 7 is open", async () => {
    const d = cappedDeps(1, {
      openTicketPrIssues: async () => [7],
      listIssues: async () => [issue(9, ["priority:high"])],
    });

    const lines = await loggedLines(() =>
      createImplementationLoopTickHandler(d.deps)({}),
    );

    expect(d.started).toEqual([]);
    expect(lines).toEqual([
      "[implementation-loop] acme/widgets: starts nothing — 1 ticket pull request(s) or run(s) without one are open, max_open_prs is 1",
    ]);
  });
});

describe("a ticket whose text says it depends on another issue", () => {
  const dependent = {
    ...issue(9, ["priority:high"]),
    body: "Depends on #7",
  };
  const readFrom =
    (issues: IssueRef[]): LoopTickDeps["getIssue"] =>
    async (_repo, number) =>
      issues.find((candidate) => candidate.number === number) ?? null;
  const closed = (number: number): IssueRef => ({
    ...issue(number, ["priority:high"]),
    state: "closed",
  });
  const mintedIssues = (d: ReturnType<typeof deps>) =>
    d.minted.map(
      (task) =>
        (task.contextBundle as { github_issue_number: number })
          .github_issue_number,
    );

  it("starts #7 in the free slot when #9 depends on open #7 that has a priority label", async () => {
    const d = deps({
      listIssues: async () => [dependent],
      getIssue: readFrom([issue(7, ["priority:low"])]),
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(mintedIssues(d)).toEqual([7]);
  });

  it("starts nothing and says #7 is outside the backlog when #7 has no priority label", async () => {
    const d = deps({
      listIssues: async () => [dependent],
      getIssue: readFrom([issue(7, [])]),
    });

    const lines = await loggedLines(() =>
      createImplementationLoopTickHandler(d.deps)({}),
    );

    expect(mintedIssues(d)).toEqual([]);
    expect(lines).toContain(
      "[implementation-loop] acme/widgets: skipped #9 — waits on #7 (outside the backlog: no priority label)",
    );
  });

  it("starts #9 when #7 is closed", async () => {
    const d = deps({
      listIssues: async () => [dependent],
      getIssue: readFrom([closed(7)]),
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(mintedIssues(d)).toEqual([9]);
  });

  it("starts nothing for #9 when reading #7 fails", async () => {
    const d = deps({
      listIssues: async () => [dependent],
      getIssue: async () => {
        throw new Error("GitHub is down");
      },
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(mintedIssues(d)).toEqual([]);
  });

  it("starts neither #7 nor #9 when each depends on the other", async () => {
    const cyclic = { ...issue(7, ["priority:high"]), body: "Depends on #9" };
    const d = deps({
      listIssues: async () => [dependent, cyclic],
      getIssue: readFrom([dependent, cyclic]),
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(mintedIssues(d)).toEqual([]);
  });

  it("starts #5, the bottom of the chain, when #9 depends on #7 and #7 depends on #5", async () => {
    const middle = { ...issue(7, ["priority:high"]), body: "Needs #5" };
    const d = deps({
      listIssues: async () => [dependent, middle],
      getIssue: readFrom([middle, issue(5, ["priority:low"])]),
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(mintedIssues(d)).toEqual([5]);
  });

  it("starts #7 once when #7 is in the backlog behind #9", async () => {
    const seven = issue(7, ["priority:low"]);
    const d = deps({
      listIssues: async () => [dependent, seven],
      getIssue: readFrom([seven]),
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(mintedIssues(d)).toEqual([7]);
  });

  it("starts the linked blocker #4 in place of #9 when it has a priority label", async () => {
    const linked = { ...issue(9, ["priority:high"]), blockedByCount: 1 };
    const d = deps({
      listIssues: async () => [linked],
      openBlockers: async () => [4],
      getIssue: readFrom([issue(4, ["priority:medium"])]),
    });

    await createImplementationLoopTickHandler(d.deps)({});

    expect(mintedIssues(d)).toEqual([4]);
  });
});

describe("a re-queued ticket whose task is completed", () => {
  it.each([
    [true, [7]],
    [false, []],
  ])(
    "with pull request 77 open and draft %s starts tickets %j",
    async (draft, tickets) => {
      const d = deps({
        activeTaskByIssue: async () => ({ id: "t-7", status: "completed" }),
        branchExists: async () => true,
        openPrForBranch: async () => ({
          number: 77,
          url: "https://gh/acme/widgets/pull/77",
          draft,
        }),
      });

      await createImplementationLoopTickHandler(d.deps)({});

      expect(d.started.map((ticket) => ticket.issue.number)).toEqual(tickets);
    },
  );
});
