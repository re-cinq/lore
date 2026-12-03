import { describe, it, expect } from "vitest";
import type { PgPool } from "../../memory-store.js";
import { PgRepoEvents } from "./repo-events-pg.js";

function failingWith(code: string) {
  return {
    query: () => Promise.reject(Object.assign(new Error("boom"), { code })),
  } as unknown as PgPool;
}

describe("the Postgres events of a/b", () => {
  it("lists no event on a database without pipeline.events (42P01)", async () => {
    const events = new PgRepoEvents(failingWith("42P01"));

    expect(await events.page("a/b", { limit: 10, offset: 0 })).toEqual([]);
  });

  it("rejects with the error of a failed connection (08006)", async () => {
    const events = new PgRepoEvents(failingWith("08006"));

    await expect(
      events.page("a/b", { limit: 10, offset: 0 }),
    ).rejects.toMatchObject({
      message: "boom",
      code: "08006",
    });
  });
});
