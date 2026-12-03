import { describe, expect, it } from "vitest";
import {
  readCodeReview,
  reviewQueues,
  type ReviewReads,
  type ReviewRun,
} from "./code-review-sections.js";

const PULL = (number: number) => ({
  number,
  title: `Change ${number}`,
  url: `https://github.com/acme/widgets/pull/${number}`,
  state: "open",
});

const DRAFT = (number: number) => ({ ...PULL(number), draft: true });

function run(
  over: Partial<ReviewRun> & { id: string; pr: number | null },
): ReviewRun {
  const { pr, ...rest } = over;

  return {
    blueprint_name: "code-review",
    subject_key: null,
    status: "finished",
    outcome: "success",
    reason: null,
    created_at: "2026-10-23T10:00:00.000Z",
    args_pr_number: pr,
    pr_url: pr === null ? null : PULL(pr).url,
    pipeline: [],
    ...rest,
  };
}

describe("reviewQueues", () => {
  it("puts #7 with a running review under current and the unreviewed #8 and draft #9 in the backlog", () => {
    const queues = reviewQueues(
      [PULL(7), PULL(8), DRAFT(9)],
      [run({ id: "r1", pr: 7, status: "running", outcome: null })],
    );

    expect({
      current: queues.current.map((r) => [r.pr_number, r.line, r.state]),
      backlog: queues.backlog.map((r) => [r.pr_number, r.state, r.draft]),
      recent: queues.recent,
    }).toEqual({
      current: [[7, "review", "running"]],
      backlog: [
        [8, "unreviewed", false],
        [9, "draft", true],
      ],
      recent: [],
    });
  });

  it("puts open #8 whose newest review passed under awaiting merge, and lists it under recent too", () => {
    const queues = reviewQueues(
      [PULL(8)],
      [
        run({
          id: "old",
          pr: 8,
          outcome: "changes_requested",
          created_at: "2026-10-22T10:00:00.000Z",
        }),
        run({
          id: "new",
          pr: 8,
          blueprint_name: "code-review-recheck",
          created_at: "2026-10-23T10:00:00.000Z",
        }),
      ],
    );

    expect({
      awaiting: queues.awaiting_merge.map((r) => [r.run_id, r.line, r.state]),
      recent: queues.recent.map((r) => r.run_id),
    }).toEqual({
      awaiting: [["new", "re-check", "success"]],
      recent: ["new"],
    });
  });

  it("parks open #8 whose newest review requested changes and open #9 whose review failed", () => {
    const queues = reviewQueues(
      [PULL(8), PULL(9)],
      [
        run({ id: "a", pr: 8, outcome: "changes_requested" }),
        run({ id: "b", pr: 9, status: "failed", outcome: "failed" }),
      ],
    );

    expect({
      parked: queues.parked.map((r) => [r.pr_number, r.state]),
      others: [queues.backlog, queues.awaiting_merge],
    }).toEqual({
      parked: [
        [8, "changes_requested"],
        [9, "failed"],
      ],
      others: [[], []],
    });
  });

  it("names a settled run's pull request from its number when it is no longer open, and keeps recent to ten", () => {
    const runs = Array.from({ length: 12 }, (_, i) =>
      run({
        id: `r${i}`,
        pr: 100 + i,
        created_at: `2026-10-${String(1 + i).padStart(2, "0")}T10:00:00.000Z`,
      }),
    );
    const queues = reviewQueues([], runs);

    expect({
      count: queues.recent.length,
      first: [queues.recent[0].run_id, queues.recent[0].title],
    }).toEqual({ count: 10, first: ["r11", "Pull request #111"] });
  });
});

describe("reviewQueues past ten recent reviews", () => {
  it("answers 10 of 20 settled reviews by default and 15 when the page asks for 15", () => {
    const settled = Array.from({ length: 20 }, (_, at) =>
      run({
        id: `run-${at}`,
        pr: 100 + at,
        created_at: `2026-10-23T10:${String(at).padStart(2, "0")}:00.000Z`,
      }),
    );

    expect([
      reviewQueues([], settled).recent.length,
      reviewQueues([], settled, 15).recent.length,
    ]).toEqual([10, 15]);
  });
});

function reviewReads(over: Partial<ReviewReads> = {}) {
  const asked: unknown[] = [];
  const reads: ReviewReads = {
    runs: async (query) => {
      asked.push(query);

      return query.subject === `pr_url:${PULL(8).url}`
        ? [run({ id: "old-8", pr: 8, created_at: "2026-10-01T10:00:00.000Z" })]
        : [];
    },
    openPulls: async () => [PULL(8), { ...PULL(6), state: "merged" }],
    ...over,
  };

  return { asked, reads };
}

describe("readCodeReview", () => {
  it("reads thirty runs of each review line, asks the review line by subject for open #8 alone, and puts its old passed review under awaiting merge", async () => {
    const { asked, reads } = reviewReads();

    const queues = await readCodeReview(reads, {});

    expect({
      asked,
      awaiting: queues.awaiting_merge.map((r) => [r.pr_number, r.run_id]),
    }).toEqual({
      asked: [
        { line: "code-review", limit: 30 },
        { line: "code-review-recheck", limit: 30 },
        { line: "code-review-reply", limit: 30 },
        { line: "code-review", subject: `pr_url:${PULL(8).url}`, limit: 1 },
      ],
      awaiting: [[8, "old-8"]],
    });
  });

  it("asks no subject for open #8 when a re-check among the newest runs already names it", async () => {
    const { asked, reads } = reviewReads();
    const newest = reads.runs;

    reads.runs = async (query) =>
      query.line === "code-review-recheck"
        ? [run({ id: "re-8", pr: 8, blueprint_name: "code-review-recheck" })]
        : newest(query);

    const queues = await readCodeReview(reads, {});

    expect({
      subjects: asked.filter((query) => "subject" in (query as object)),
      awaiting: queues.awaiting_merge.map((r) => [r.pr_number, r.line]),
    }).toEqual({ subjects: [], awaiting: [[8, "re-check"]] });
  });

  it("gathers 13 of 20 settled reviews when the page asks for 12", async () => {
    const settled = Array.from({ length: 20 }, (_, at) =>
      run({
        id: `run-${at}`,
        pr: 100 + at,
        created_at: `2026-10-23T10:${String(at).padStart(2, "0")}:00.000Z`,
      }),
    );
    const { reads } = reviewReads({
      runs: async (query) => (query.line === "code-review" ? settled : []),
      openPulls: async () => [],
    });

    const queues = await readCodeReview(reads, { recent: 12 });

    expect(queues.recent.map((row) => row.run_id)).toEqual(
      Array.from({ length: 13 }, (_, at) => `run-${19 - at}`),
    );
  });

  it("rejects with the code host's error when the pull requests throw before reading, leaving the floor read that failed meanwhile handled", async () => {
    const floorFailed = Promise.reject(new Error("floor unavailable"));
    const { reads } = reviewReads({
      runs: () => floorFailed,
      openPulls: () => {
        throw new Error("GitHub not configured");
      },
    });

    await expect(readCodeReview(reads, {})).rejects.toThrow(
      new Error("GitHub not configured"),
    );
  });

  it("rejects with the floor's error when open #8's older review cannot be read", async () => {
    const { reads } = reviewReads({
      runs: async (query) =>
        query.subject ? Promise.reject(new Error("floor unavailable")) : [],
    });

    await expect(readCodeReview(reads, {})).rejects.toThrow(
      new Error("floor unavailable"),
    );
  });
});

describe("reviewQueues on runs missing their pull request's details", () => {
  it("keeps two runs with no pull request as two recent rows titled Pull request, names #12 from its url, and shows a settled run with no outcome by its status", () => {
    const queues = reviewQueues(
      [],
      [
        run({ id: "r1", pr: null, created_at: "2026-10-23T12:00:00.000Z" }),
        run({ id: "r2", pr: null, created_at: "2026-10-23T11:00:00.000Z" }),
        run({
          id: "r3",
          pr: 12,
          args_pr_number: null,
          outcome: null,
          status: "failed",
          created_at: "2026-10-23T10:00:00.000Z",
        }),
      ],
    );

    expect(
      queues.recent.map((r) => [r.run_id, r.title, r.pr_url, r.state]),
    ).toEqual([
      ["r1", "Pull request", null, "success"],
      ["r2", "Pull request", null, "success"],
      ["r3", "Pull request #12", PULL(12).url, "failed"],
    ]);
  });

  it("names the line of a run outside the review family by the line itself", () => {
    const queues = reviewQueues(
      [PULL(7)],
      [run({ id: "r1", pr: 7, blueprint_name: "nightly-review" })],
    );

    expect(queues.awaiting_merge.map((r) => r.line)).toEqual([
      "nightly-review",
    ]);
  });
});
