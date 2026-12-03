import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { pgRefineAsks } from "./refine-asks-pg.js";
import type { RefineAsk } from "./refine-asks.js";

function dbAnswering(rows: object[]) {
  const queries: Array<{ text: string; params: unknown[] }> = [];
  const db = () =>
    ({
      query: async (text: string, params: unknown[]) => {
        queries.push({ text, params });

        return { rows };
      },
    }) as unknown as Pool;

  return { db, queries };
}

const ASK: RefineAsk = {
  planId: "p1",
  slot: "intent",
  title: "Intent",
  baseHash: "3f9a",
  inputs: { answered: [], resolved: [] },
  uses: undefined,
  brief: "Refine the section Intent.",
};

describe("pgRefineAsks", () => {
  it("records ana's ask on p1's intent section, its inputs as JSON text and its missing uses as NULL", async () => {
    const { db, queries } = dbAnswering([]);

    await pgRefineAsks(db).record(ASK);

    expect(queries).toMatchObject([
      {
        text: expect.stringContaining("ON CONFLICT"),
        params: [
          "p1",
          "intent",
          "Intent",
          "3f9a",
          '{"answered":[],"resolved":[]}',
          null,
          "Refine the section Intent.",
        ],
      },
    ]);
  });

  it("reads p1's pending ask on its intent section", async () => {
    const { db, queries } = dbAnswering([
      {
        slot: "intent",
        title: "Intent",
        baseHash: "3f9a",
        inputs: {},
        uses: {},
        brief: "Refine the section Intent.",
      },
    ]);

    expect({
      pending: await pgRefineAsks(db).pending("p1"),
      params: queries.map(({ params }) => params),
    }).toEqual({
      pending: {
        planId: "p1",
        slot: "intent",
        title: "Intent",
        baseHash: "3f9a",
        inputs: {},
        uses: {},
        brief: "Refine the section Intent.",
      },
      params: [["p1"]],
    });
  });

  it("reads no pending ask for p1 when none was recorded", async () => {
    const { db } = dbAnswering([]);

    expect(await pgRefineAsks(db).pending("p1")).toBeNull();
  });

  it("clears p1's ask", async () => {
    const { db, queries } = dbAnswering([]);

    await pgRefineAsks(db).clear("p1");

    expect(queries).toMatchObject([
      { text: expect.stringContaining("DELETE"), params: ["p1"] },
    ]);
  });
});
