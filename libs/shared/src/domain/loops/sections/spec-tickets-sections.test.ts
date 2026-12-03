import { describe, expect, it } from "vitest";
import type { LoopRun } from "../loop-sections.js";
import { ticketsQueues } from "./spec-tickets-sections.js";

const SINCE = "2026-10-17T00:00:00Z";

const run = (
  id: string,
  spec: string,
  over: Partial<LoopRun> = {},
): LoopRun => ({
  id,
  pr_url: null,
  subject_key: `key:acme/widgets:specs/${spec}/spec.md@${id}`,
  status: "running",
  outcome: null,
  reason: null,
  created_at: "2026-10-20T10:00:00Z",
  pipeline: [{ node_id: "decompose", state: "running" }],
  ...over,
});

const keys = (rows: { ref: string; state: string; blocked: string | null }[]) =>
  rows.map((row) => [row.ref, row.state, row.blocked]);

describe("ticketsQueues", () => {
  it("puts the widgets spec being split under current, titled by its path and linked to its run", () => {
    const queues = ticketsQueues({
      runs: [run("r1", "widgets")],
      since: SINCE,
      skips: [],
    });

    expect({
      current: queues.current.map((row) => [row.ref, row.title, row.run_id]),
      backlog: queues.backlog,
      awaiting: queues.awaiting_merge,
    }).toEqual({
      current: [["widgets", "specs/widgets/spec.md", "r1"]],
      backlog: [],
      awaiting: [],
    });
  });

  it("parks the billing spec whose newest run failed with its reason, lists widgets ticketed this week under recent, and leaves out a success from 2 weeks ago", () => {
    const queues = ticketsQueues({
      runs: [
        run("r3", "billing", {
          status: "failed",
          outcome: "failed",
          reason: "decompose broke",
        }),
        run("r2", "widgets", { status: "finished", outcome: "success" }),
        run("r1", "old", {
          status: "finished",
          outcome: "success",
          created_at: "2026-10-03T10:00:00Z",
        }),
      ],
      since: SINCE,
      skips: [],
    });

    expect({
      parked: keys(queues.parked),
      recent: keys(queues.recent),
      current: queues.current,
    }).toEqual({
      parked: [["billing", "failed", "decompose broke"]],
      recent: [["widgets", "finished", null]],
      current: [],
    });
  });

  it("lets a spec's newer successful run outrank the failed one before it, so billing is recent and not parked", () => {
    const queues = ticketsQueues({
      runs: [
        run("r5", "billing", { status: "finished", outcome: "success" }),
        run("r4", "billing", {
          status: "failed",
          outcome: "failed",
          reason: "decompose broke",
          created_at: "2026-10-19T10:00:00Z",
        }),
      ],
      since: SINCE,
      skips: [],
    });

    expect({ parked: queues.parked, recent: keys(queues.recent) }).toEqual({
      parked: [],
      recent: [["billing", "finished", null]],
    });
  });

  it("interleaves the skipped merge of PR 5 between newer and older runs in recent, newest first", () => {
    const queues = ticketsQueues({
      runs: [
        run("r3", "auth", {
          status: "finished",
          outcome: "success",
          created_at: "2026-10-22T10:00:00Z",
        }),
        run("r2", "widgets", {
          status: "finished",
          outcome: "success",
          created_at: "2026-10-20T10:00:00Z",
        }),
      ],
      since: SINCE,
      skips: [
        {
          repo: "acme/widgets",
          prNumber: 5,
          prUrl: null,
          title: "Add billing spec",
          reason: "no_spec_changed",
          detail: "no spec changed",
          createdAt: "2026-10-21T10:00:00Z",
        },
      ],
    });

    expect(keys(queues.recent)).toEqual([
      ["auth", "finished", null],
      ["#5", "skipped", "no spec changed"],
      ["widgets", "finished", null],
    ]);
  });

  it("leaves out a plan run whose key names no spec, and a run with no key, answering empty sections", () => {
    const queues = ticketsQueues({
      runs: [
        run("r2", "widgets", { subject_key: "plan:acme/widgets:42" }),
        run("r1", "widgets", { subject_key: null }),
      ],
      since: SINCE,
      skips: [],
    });

    expect(queues).toEqual({
      current: [],
      backlog: [],
      parked: [],
      awaiting_merge: [],
      recent: [],
    });
  });
});
