import { describe, it, expect, vi, afterEach } from "vitest";
import type { Pool } from "pg";
import { saveDocListing } from "./pushed-items.js";

const undefinedColumn = Object.assign(
  new Error('column "kind" of relation "utopia_pushed_items" does not exist'),
  { code: "42703" },
);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("saveDocListing", () => {
  it("logs one line and resolves when the kind column does not exist yet (42703)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const pool = {
      query: async () => Promise.reject(undefinedColumn),
    } as unknown as Pool;

    await saveDocListing(pool, "o/r", "specs/a/spec.md", {
      kind: "spec",
      status: null,
    });

    expect(warn.mock.calls).toEqual([
      [
        '[utopia] listing o/r specs/a/spec.md was not saved: column "kind" of relation "utopia_pushed_items" does not exist',
      ],
    ]);
  });
});
