// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { statusTone, StatusPillFor } from "./status-tone";

describe("statusTone", () => {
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
        statuses.map((status) => [status, statusTone(status)]),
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

  it("colours an event's delivery and a job run: done and success green, processing blue, dead red, undelivered grey", () => {
    const statuses = ["done", "success", "processing", "dead", "undelivered"];

    expect(
      Object.fromEntries(
        statuses.map((status) => [status, statusTone(status)]),
      ),
    ).toEqual({
      done: "ok",
      success: "ok",
      processing: "running",
      dead: "err",
      undelivered: "idle",
    });
  });

  it("returns idle for a status it does not know", () => {
    expect(statusTone("archived")).toBe("idle");
  });
});

describe("StatusPillFor", () => {
  it("draws needs-human-help as a Needs human help pill in the amber tone", () => {
    const { container } = render(<StatusPillFor status="needs-human-help" />);
    const pill = container.firstElementChild;

    expect({
      label: pill?.textContent,
      warn: /_warn_/.test(pill?.className ?? ""),
    }).toEqual({ label: "Needs human help", warn: true });
  });
});
