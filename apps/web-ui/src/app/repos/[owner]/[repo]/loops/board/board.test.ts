import { describe, it, expect } from "vitest";
import type { RepoLoop } from "@/lib/api/loops";
import type { ImplementationLoop } from "@/lib/api/backlog";
import type { CodeReview } from "@/lib/api/code-review";
import type { IssueTriage } from "@/lib/api/triage";
import {
  implementationSections,
  loopBoard,
  pausedNotice,
  mergeSections,
  reviewSections,
  triageSections,
  upkeepSections,
  digestSections,
  ticketsSections,
  boardSubject,
  type LoopRead,
} from "./board";
import { sectionLimitsOf } from "./section-limits";

const loop = (key: RepoLoop["key"], label: string): RepoLoop => ({
  key,
  label,
  description: "",
  enabled: true,
  paused: null,
  held: null,
});

const REVIEW = loop("review", "Code review");
const TRIAGE = loop("triage", "Issue triage");

const empty = {
  current: [],
  backlog: [],
  parked: [],
  awaiting_merge: [],
  recent: [],
};

const review = (over: Partial<CodeReview>): LoopRead => ({
  loop: REVIEW,
  sections: reviewSections(REVIEW, { ...empty, ...over }),
});

const triage = (over: Partial<IssueTriage>): LoopRead => ({
  loop: TRIAGE,
  sections: triageSections(TRIAGE, { ...empty, ...over }),
});

const pr = (n: number, created_at: string | null = null) => ({
  pr_number: n,
  pr_url: `https://github.com/acme/widgets/pull/${n}`,
  title: `Change ${n}`,
  draft: false,
  line: "review",
  state: "running",
  run_id: `run-${n}`,
  pipeline: [],
  created_at,
});

const issue = (n: number, created_at: string | null = null) => ({
  issue_number: n,
  issue_url: `https://github.com/acme/widgets/issues/${n}`,
  title: `Issue ${n}`,
  state: "diagnosed",
  run_id: `run-i${n}`,
  pipeline: [],
  created_at,
});

describe("loopBoard", () => {
  it("joins code review's and triage's Current rows into one Current, grouped by loop in the order the loops are read", () => {
    const board = loopBoard(
      [review({ current: [pr(7), pr(8)] }), triage({ current: [issue(3)] })],
      EVERY_ROW,
    );
    const current = board.sections.find((s) => s.key === "current");

    expect({
      headings: board.sections.map((s) => s.heading),
      current: current?.rows.map((r) => [r.loop.label, r.ref]),
      runIds: board.runIds,
    }).toEqual({
      headings: ["Current", "Backlog", "Recently addressed"],
      current: [
        ["Code review", "#7"],
        ["Code review", "#8"],
        ["Issue triage", "#3"],
      ],
      runIds: ["run-7", "run-8", "run-i3"],
    });
  });

  it("orders Recently addressed newest first across loops, a row with no time last", () => {
    const board = loopBoard(
      [
        review({ recent: [pr(7, "2026-10-20T00:00:00Z"), pr(8, null)] }),
        triage({ recent: [issue(3, "2026-10-22T00:00:00Z")] }),
      ],
      EVERY_ROW,
    );

    expect(
      board.sections.find((s) => s.key === "recent")?.rows.map((r) => r.ref),
    ).toEqual(["#3", "#7", "#8"]);
  });

  it("shows Parked and Awaiting merge only when a loop has a row there", () => {
    const board = loopBoard([review({ awaiting_merge: [pr(9)] })], EVERY_ROW);

    expect(board.sections.map((s) => s.key)).toEqual([
      "current",
      "backlog",
      "awaiting_merge",
      "recent",
    ]);
  });

  it("names a loop that could not be read and keeps the other loops' rows", () => {
    const board = loopBoard(
      [
        {
          loop: REVIEW,
          sections: null,
          failure: "Could not load Code review (HTTP 502)",
        },
        triage({ backlog: [issue(4)] }),
      ],
      EVERY_ROW,
    );

    expect({
      failures: board.failures,
      backlog: board.sections
        .find((s) => s.key === "backlog")
        ?.rows.map((r) => r.ref),
    }).toEqual({
      failures: ["Could not load Code review (HTTP 502)"],
      backlog: ["#4"],
    });
  });

  it("says above the Backlog which shown loops are switched off, and what fills an empty backlog for each", () => {
    const off = { ...loop("triage", "Issue triage"), enabled: false };
    const board = loopBoard(
      [
        review({}),
        {
          loop: off,
          sections: triageSections(off, empty),
          backlogNotice: pausedNotice(off),
        },
      ],
      EVERY_ROW,
    );
    const backlog = board.sections.find((s) => s.key === "backlog");

    expect({ notices: backlog?.notices, empty: backlog?.emptyText }).toEqual({
      notices: [
        "Paused: Issue triage is switched off. Nothing in its backlog is picked until it is switched on above.",
      ],
      empty:
        "The backlog is empty. Every open pull request no review has looked at waits here. Label an issue triage: needs-triage to have it triaged.",
    });
  });
});

describe("loop rows", () => {
  it("draws a review row as its pull request, tagged with its review line, and a triage row as its issue with its label as the state", () => {
    const [reviewRow] = reviewSections(REVIEW, {
      ...empty,
      parked: [{ ...pr(7), state: "changes_requested", line: "re-check" }],
    }).parked;
    const [triageRow] = triageSections(TRIAGE, {
      ...empty,
      parked: [{ ...issue(3), state: "needs-reproduction" }],
    }).parked;

    expect({
      review: [
        reviewRow.ref,
        reviewRow.url,
        reviewRow.prUrl,
        reviewRow.tag,
        reviewRow.state,
      ],
      triage: [triageRow.ref, triageRow.url, triageRow.prUrl, triageRow.state],
    }).toEqual({
      review: [
        "#7",
        "https://github.com/acme/widgets/pull/7",
        "https://github.com/acme/widgets/pull/7",
        "re-check",
        "changes_requested",
      ],
      triage: [
        "#3",
        "https://github.com/acme/widgets/issues/3",
        null,
        "needs-reproduction",
      ],
    });
  });

  it("draws an auto-merge row as its pull request, its blocked reason beside the title", () => {
    const MERGE = loop("merge", "Auto merge");
    const [row] = mergeSections(MERGE, {
      ...empty,
      parked: [
        {
          pr_number: 4,
          pr_url: "https://github.com/acme/widgets/pull/4",
          title: "Fix",
          state: "blocked",
          blocked: "Needs a code owner's approval",
          run_id: null,
          pipeline: null,
          created_at: null,
        },
      ],
    }).parked;

    expect([row.ref, row.state, row.tag, row.prUrl]).toEqual([
      "#4",
      "blocked",
      "Needs a code owner's approval",
      "https://github.com/acme/widgets/pull/4",
    ]);
  });

  it("draws an upkeep run as its day with why it stopped, and its open pull request as #40 linked to itself", () => {
    const UPKEEP = loop("upkeep", "Spec upkeep");
    const sections = upkeepSections(UPKEEP, {
      ...empty,
      parked: [
        {
          ref: "2026-10-19",
          url: null,
          title: "Spec upkeep",
          state: "failed",
          blocked: "ci stayed red",
          run_id: "run-1",
          pipeline: [],
          created_at: "2026-10-19T10:00:00Z",
        },
      ],
      awaiting_merge: [
        {
          ref: "#40",
          url: "https://github.com/acme/widgets/pull/40",
          title: "Spec upkeep",
          state: "open",
          blocked: null,
          run_id: null,
          pipeline: null,
          created_at: null,
        },
      ],
    });
    const [run] = sections.parked;
    const [pull] = sections.awaiting_merge;

    expect([
      [run.ref, run.tag, run.runId],
      [pull.ref, pull.prUrl],
    ]).toEqual([
      ["2026-10-19", "ci stayed red", "run-1"],
      ["#40", "https://github.com/acme/widgets/pull/40"],
    ]);
  });

  it("says a switched-off spec upkeep starts no run, rather than that nothing in its backlog is picked", () => {
    expect(
      pausedNotice({ ...loop("upkeep", "Spec upkeep"), enabled: false }),
    ).toBe(
      "Paused: Spec upkeep is switched off. It starts no run until it is switched on above.",
    );
  });

  it("draws a digest post as its day linked to its run, with no pull request", () => {
    const DIGEST = loop("digest", "Daily digest");
    const [post] = digestSections(DIGEST, {
      ...empty,
      recent: [
        {
          ref: "2026-10-22",
          title: "Daily digest",
          state: "posted",
          run_id: "run-1",
          pipeline: null,
          created_at: "2026-10-22T07:00:00Z",
        },
      ],
    }).recent;

    expect([post.ref, post.state, post.runId, post.prUrl]).toEqual([
      "2026-10-22",
      "posted",
      "run-1",
      null,
    ]);
  });

  it("heads the subject column Run for spec upkeep alone, Post for the digest alone, and Work for both", () => {
    const upkeep = loop("upkeep", "Spec upkeep");
    const digest = loop("digest", "Daily digest");

    expect([
      boardSubject([upkeep]),
      boardSubject([digest]),
      boardSubject([upkeep, digest]),
    ]).toEqual(["Run", "Post", "Work"]);
  });

  it("draws a spec tickets run as its spec name with why it stopped, linked to its run and to no pull request", () => {
    const TICKETS = loop("tickets", "Spec tickets");
    const sections = ticketsSections(TICKETS, {
      ...empty,
      parked: [
        {
          ref: "billing",
          url: null,
          title: "specs/billing/spec.md",
          state: "failed",
          blocked: "decompose broke",
          run_id: "run-1",
          pipeline: [],
          created_at: "2026-10-20T10:00:00Z",
        },
      ],
    });
    const [run] = sections.parked;

    expect([run.ref, run.title, run.tag, run.runId, run.prUrl]).toEqual([
      "billing",
      "specs/billing/spec.md",
      "decompose broke",
      "run-1",
      null,
    ]);
  });

  it("heads the subject column Spec for the spec tickets loop alone, and says a switched-off loop starts no run", () => {
    const TICKETS = loop("tickets", "Spec tickets");

    expect([
      boardSubject([TICKETS]),
      pausedNotice({ ...TICKETS, enabled: false }),
    ]).toEqual([
      "Spec",
      "Paused: Spec tickets is switched off. It starts no run until it is switched on above.",
    ]);
  });
});

describe("a page of rows at a time", () => {
  it("shows all 7 current pull requests, 5 of 6 recent ones with more to load, and 3 awaiting merge with none", () => {
    const board = loopBoard(
      [
        review({
          current: [1, 2, 3, 4, 5, 6, 7].map((n) => pr(n)),
          recent: [11, 12, 13, 14, 15, 16].map((n) =>
            pr(n, `2026-10-${n}T00:00:00Z`),
          ),
          awaiting_merge: [21, 22, 23].map((n) => pr(n)),
        }),
      ],
      sectionLimitsOf({}),
    );
    const shown = (key: string) =>
      board.sections.find((section) => section.key === key);

    expect(
      ["current", "recent", "awaiting_merge"].map((key) => [
        key,
        shown(key)?.rows.length,
        shown(key)?.hasMore,
      ]),
    ).toEqual([
      ["current", 7, false],
      ["recent", 5, true],
      ["awaiting_merge", 3, false],
    ]);
  });
});

describe("loops still loading", () => {
  it("says an empty section is waiting for Auto merge and Spec tickets, not that it holds nothing, and names them on the board", () => {
    const board = loopBoard([review({})], EVERY_ROW, [
      loop("merge", "Auto merge"),
      loop("tickets", "Spec tickets"),
    ]);
    const current = board.sections.find((section) => section.key === "current");

    expect([board.loading, current?.emptyText]).toEqual([
      ["Auto merge", "Spec tickets"],
      "Loading Auto merge and Spec tickets…",
    ]);
  });

  it("keeps a section's own empty text once no loop is loading", () => {
    const board = loopBoard([review({})], EVERY_ROW, []);

    expect([
      board.loading,
      board.sections.find((section) => section.key === "current")?.emptyText,
    ]).toEqual([[], "Nothing is being worked right now."]);
  });
});

const EVERY_ROW = {
  backlog: 200,
  parked: 200,
  awaiting_merge: 200,
  recent: 200,
};

describe("implementationSections", () => {
  const IMPLEMENTATION = loop("implementation", "Implementation loop");
  const running = (issueNumber: number) => ({
    issue_number: issueNumber,
    issue_url: `https://github.com/acme/widgets/issues/${issueNumber}`,
    title: `Ticket ${issueNumber}`,
    priority: "priority:high",
    pr_url: null,
    state: "running",
    created_at: "2026-08-01T00:00:00Z",
    hold: null,
    run_id: `run-${issueNumber}`,
    pipeline: null,
  });

  it("shows tickets 7 and 9, each linked to its own run, under Current", () => {
    const backlog: ImplementationLoop = {
      enabled: true,
      onboarding: { merged: true, pr_url: null, last_task: null },
      current: [running(7), running(9)],
      current_run_id: "run-7",
      current_run_ids: ["run-7", "run-9"],
      next: [],
      parked: [],
      recent: [],
      awaiting_merge: [],
    };

    const board = loopBoard(
      [
        {
          loop: IMPLEMENTATION,
          sections: implementationSections(IMPLEMENTATION, backlog),
        },
      ],
      EVERY_ROW,
    );
    const current = board.sections.find((s) => s.key === "current");

    expect(current?.rows.map((r) => [r.ref, r.runId])).toEqual([
      ["#7", "run-7"],
      ["#9", "run-9"],
    ]);
  });
});
