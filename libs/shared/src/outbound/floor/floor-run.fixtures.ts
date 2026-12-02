// One small floor run, its line and a start-by-hand event, as the floor's API answers them.
import type { FloorEventView, LineBody, RunView } from "@re-cinq/floor-client";
import type { HandStartLine } from "./run-node-by-hand.js";

export const PR_URL = "https://github.com/re-cinq/lore/pull/412";

export const FLOOR_RUN: RunView = {
  id: "run-1",
  lineId: "code-review",
  lineHash: "hash-1",
  repo: "github.com/re-cinq/lore",
  subjectKey: `pr_url:${PR_URL}`,
  startItems: {
    repo: { kind: "git", ref: "github.com/re-cinq/lore@fix/login", by: "lore" },
    pr_url: { kind: "value", ref: PR_URL, by: "lore" },
  },
  createdAt: "2026-09-30T10:00:00.000Z",
  outcome: null,
  reason: null,
  finishedAt: null,
};

/** A code-review line with a node started by hand, its exit and its fail node. */
export const LINE: LineBody & HandStartLine = {
  entry: "review",
  exit: "done",
  fail: "gave-up",
  args: {},
  nodes: [
    { id: "review", station: "code-review" },
    { id: "post-review", station: "post-review", start: "manual.review.post" },
    { id: "done" },
    { id: "gave-up" },
  ],
  edges: [],
};

export const POSTED: FloorEventView = {
  id: "event-7",
  name: "node.review.start",
  payload: { runId: "run-1", requestedBy: "gedaiu" },
  dedupeKey: null,
  tags: [],
  runId: null,
  availableAt: "2026-10-06T10:00:00.000Z",
  createdAt: "2026-10-06T10:00:00.000Z",
  claimedAt: null,
  claimedBy: null,
  ackedAt: null,
  attempts: 0,
  lastError: null,
  deadAt: null,
  droppedAt: null,
};

export const ACKED = { ...POSTED, ackedAt: "2026-10-06T10:00:01.000Z" };
