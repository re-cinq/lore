import { describe, expect, it } from "vitest";
import {
  readWorkflowUpdateStatus,
  workflowStatusLine,
} from "./workflow-update-status";

const PULL = { number: 87, url: "https://github.com/acme/app/pull/87" };

describe("workflowStatusLine", () => {
  it("is the open pull request when there is one, even beside a recorded error", () => {
    expect(
      [
        { pull_request: PULL, error: null },
        { pull_request: PULL, error: "GitHub refused the commit (403)" },
      ].map(workflowStatusLine),
    ).toEqual([
      { kind: "pull-request", ...PULL },
      { kind: "pull-request", ...PULL },
    ]);
  });

  it("is the recorded error when no pull request is open", () => {
    expect(
      workflowStatusLine({
        pull_request: null,
        error: "GitHub refused the commit (403)",
      }),
    ).toEqual({ kind: "error", text: "GitHub refused the commit (403)" });
  });

  it("is nothing when there is neither, or no status was read", () => {
    expect(
      [{ pull_request: null, error: null }, null].map(workflowStatusLine),
    ).toEqual([null, null]);
  });
});

describe("readWorkflowUpdateStatus", () => {
  it("answers what lore-api says", async () => {
    const status = { pull_request: PULL, error: null };

    expect(
      await readWorkflowUpdateStatus(async () => ({
        status: "ok",
        data: status,
      })),
    ).toEqual(status);
  });

  it("answers nothing, and does not throw, when lore-api refuses, fails or cannot be reached", async () => {
    const failures = [
      async () => ({
        status: "error" as const,
        message: "HTTP 403",
        code: 403,
      }),
      async () => ({ status: "unconfigured" as const }),
      async () => Promise.reject(new Error("socket hang up")),
    ];

    expect(await Promise.all(failures.map(readWorkflowUpdateStatus))).toEqual([
      null,
      null,
      null,
    ]);
  });
});
