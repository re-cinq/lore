import { describe, expect, it } from "vitest";
import pg from "pg";
import { projectOn } from "./project-boot.js";

describe("projectOn", () => {
  it("answers re-cinq/lore's one Project on a pool however often it is asked, and another for re-cinq/other or another pool", async () => {
    const pool = new pg.Pool();
    const otherPool = new pg.Pool();
    const lore = await projectOn(pool, "re-cinq/lore");

    expect({
      again: (await projectOn(pool, "re-cinq/lore")) === lore,
      otherRepo: (await projectOn(pool, "re-cinq/other")) === lore,
      otherPool: (await projectOn(otherPool, "re-cinq/lore")) === lore,
      repo: lore.fullName,
    }).toEqual({
      again: true,
      otherRepo: false,
      otherPool: false,
      repo: "re-cinq/lore",
    });
  });
});
