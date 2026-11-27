import { describe, expect, it } from "vitest";
import { currentCallerBearer, withCallerBearer } from "./caller-bearer.js";

describe("caller bearer context", () => {
  it("keeps each request's bearer apart across awaits", async () => {
    const seen = await Promise.all(
      ["a", "b"].map((token) =>
        withCallerBearer(token, async () => {
          await new Promise((r) => setTimeout(r, token === "a" ? 5 : 1));

          return currentCallerBearer();
        }),
      ),
    );

    expect(seen).toEqual(["a", "b"]);
    expect(currentCallerBearer()).toBeUndefined();
  });
});
