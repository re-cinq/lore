import { describe, it, expect } from "vitest";
import { UtopiaError } from "@re-cinq/lore-shared/utopia/utopia-client.js";
import { answeredLate } from "./switch-over-deps.js";

describe("a read of the knowledge base that Utopia answered late", () => {
  it("is a 504 of Utopia or a client wait that ran out, and no 500", () => {
    const ranOut = Object.assign(new Error("ran out"), {
      name: "TimeoutError",
    });

    expect(answeredLate(new UtopiaError(504, "timed_out"))).toBe(true);
    expect(answeredLate(ranOut)).toBe(true);
    expect(answeredLate(new UtopiaError(500, "boom"))).toBe(false);
  });
});
