import { describe, it, expect } from "vitest";
import { taskStatusTone } from "./task-status-tone";

describe("taskStatusTone", () => {
  it("colours every task status: done green, failed red, working blue, waiting purple, stopped grey, stuck amber", () => {
    const statuses = [
      "completed",
      "merged",
      "pr-created",
      "failed",
      "running",
      "running-local",
      "review",
      "pending",
      "queued",
      "awaiting_approval",
      "cancelled",
      "retried",
      "needs-human-help",
    ];

    expect(
      Object.fromEntries(
        statuses.map((status) => [status, taskStatusTone(status)]),
      ),
    ).toEqual({
      completed: "ok",
      merged: "ok",
      "pr-created": "ok",
      failed: "err",
      running: "running",
      "running-local": "running",
      review: "running",
      pending: "waiting",
      queued: "waiting",
      awaiting_approval: "waiting",
      cancelled: "idle",
      retried: "idle",
      "needs-human-help": "warn",
    });
  });

  it("returns idle for a status it does not know", () => {
    expect(taskStatusTone("archived")).toBe("idle");
  });
});
