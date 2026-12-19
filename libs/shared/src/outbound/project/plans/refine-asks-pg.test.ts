import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { testDatabase } from "../../../lib/test-database.js";
import { pgRefineAsks } from "./refine-asks-pg.js";
import type { RefineAsk, RefineSection } from "./refine-asks.js";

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

const INTENT: RefineSection = {
  slot: "intent",
  title: "Intent",
  baseHash: "3f9a",
  inputs: { answered: [], resolved: [] },
  uses: undefined,
};

const SCOPE: RefineSection = {
  slot: "scope",
  title: "Scope",
  baseHash: "77b1",
  inputs: { answered: [], resolved: [{ commentId: "c1" }] },
  uses: { comments: ["c1"] },
};

const ASK: RefineAsk = {
  planId: "p1",
  sections: [INTENT],
  brief: "Refine the section Intent.",
};

describe("pgRefineAsks", () => {
  it("records ana's ask on p1's intent section, its inputs as JSON text and its missing uses as NULL, beside the sections list", async () => {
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
          '[{"slot":"intent","title":"Intent","baseHash":"3f9a","inputs":{"answered":[],"resolved":[]}}]',
        ],
      },
    ]);
  });

  it("reads p1's pending ask on its intent section, as the list the row holds", async () => {
    const { db, queries } = dbAnswering([
      {
        sections: [{ ...INTENT, inputs: {}, uses: {} }],
        brief: "Refine the section Intent.",
      },
    ]);

    expect({
      pending: await pgRefineAsks(db).pending("p1"),
      params: queries.map(({ params }) => params),
    }).toEqual({
      pending: {
        planId: "p1",
        sections: [{ ...INTENT, inputs: {}, uses: {} }],
        brief: "Refine the section Intent.",
      },
      params: [["p1"]],
    });
  });

  it("reads the one-section list from the old columns of a row a previous version wrote", async () => {
    const { db } = dbAnswering([
      {
        sections: null,
        slot: "intent",
        title: "Intent",
        baseHash: "3f9a",
        inputs: {},
        uses: {},
        brief: "Refine the section Intent.",
      },
    ]);

    expect(await pgRefineAsks(db).pending("p1")).toEqual({
      planId: "p1",
      sections: [{ ...INTENT, inputs: {}, uses: {} }],
      brief: "Refine the section Intent.",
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

const database = testDatabase();

describe.skipIf(database.skipReason !== "")(
  `pgRefineAsks on a test database${database.skipReason && ` (skipped: ${database.skipReason})`}`,
  () => {
    it("round-trips a two-section ask on p1 with the first section in the old columns", async () => {
      const pool = new Pool(database.config);
      const planId = randomUUID();
      const asks = pgRefineAsks(() => pool);
      const ask: RefineAsk = {
        planId,
        sections: [INTENT, SCOPE],
        brief: "Refine Intent and Scope.",
      };

      try {
        await pool.query(
          "INSERT INTO lore.plans (id, repo, title, type, template_version, status, current_version, created_by) VALUES ($1, 're-cinq/lore', 'T', 'feature', 1, 'draft', 1, 'ada')",
          [planId],
        );
        await asks.record(ask);
        const { rows } = await pool.query(
          "SELECT slot, title, base_hash FROM lore.plan_refine_asks WHERE plan_id = $1",
          [planId],
        );

        expect({ pending: await asks.pending(planId), rows }).toEqual({
          pending: {
            ...ask,
            sections: [
              {
                slot: "intent",
                title: "Intent",
                baseHash: "3f9a",
                inputs: INTENT.inputs,
              },
              SCOPE,
            ],
          },
          rows: [{ slot: "intent", title: "Intent", base_hash: "3f9a" }],
        });
      } finally {
        await pool.query("DELETE FROM lore.plans WHERE id = $1", [planId]);
        await pool.end();
      }
    });
  },
);
