import { describe, expect, it } from "vitest";
import { endedWhy } from "./loop-infra-deferral.js";

describe("endedWhy", () => {
  it("tells the reader that whoever queued the ticket cannot write, and who can queue it again, when the run was cancelled starter_below_write", () => {
    expect(endedWhy("cancelled", "starter_below_write")).toBe(
      "the person who queued this ticket cannot write to the repository, so its run was cancelled. Someone with write access can queue it again",
    );
  });

  it("answers the run ended failed: tests red for any other reason", () => {
    expect(endedWhy("failed", "tests red")).toBe(
      "the run ended failed: tests red",
    );
  });
});
