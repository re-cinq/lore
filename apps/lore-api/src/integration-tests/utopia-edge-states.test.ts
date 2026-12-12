import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import pg from "pg";
import { PgMirroredDocRecords } from "@re-cinq/lore-shared/project/trace/mirrored-docs-pg.js";

const OWNER = "it-edges";

describe("a repository's edge states in lore.repos", () => {
  let pool: pg.Pool;

  const insertRepo = (name: string, settings: unknown) =>
    pool.query(
      "INSERT INTO lore.repos (owner, name, full_name, settings) VALUES ($1, $2, $3, $4)",
      [OWNER, name, `${OWNER}/${name}`, settings],
    );

  beforeAll(async () => {
    pool = new pg.Pool({
      host: process.env.LORE_DB_HOST || "localhost",
      port: parseInt(process.env.LORE_DB_PORT || "5432"),
      database: process.env.LORE_DB_NAME || "lore",
      user: process.env.LORE_DB_USER || "lore",
      password: process.env.LORE_DB_PASSWORD || "test",
    });
    await pool.query("DELETE FROM lore.repos WHERE owner = $1", [OWNER]);
    await insertRepo("moved", { utopia: { kb_id: "kb-1" } });
    await pool.query(
      `UPDATE lore.repos SET settings = jsonb_set(settings, '{utopia,edge_relations}', $2::jsonb)
        WHERE full_name = $1`,
      [`${OWNER}/moved`, JSON.stringify({ covers: "edges" })],
    );
    await insertRepo("plain", { utopia: { kb_id: "kb-2" } });
    await insertRepo("split", {
      utopia: { kb_id: "kb-3", edge_relations: { validated_by: "edges" } },
    });
  });

  afterAll(async () => {
    await pool?.query("DELETE FROM lore.repos WHERE owner = $1", [OWNER]);
    await pool?.end();
  });

  it("reads it-edges/moved's covers at edges whatever case it is asked in, it-edges/plain and a repo it does not hold as all statements, and it-edges/split's impossible states as all statements, logged with its name", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const records = new PgMirroredDocRecords(pool);

    expect({
      moved: await records.edgeStates("IT-EDGES/Moved"),
      plain: await records.edgeStates(`${OWNER}/plain`),
      unknown: await records.edgeStates(`${OWNER}/none`),
      split: await records.edgeStates(`${OWNER}/split`),
      logged: warn.mock.calls.map(([line]) => line),
    }).toEqual({
      moved: { covers: "edges" },
      plain: {},
      unknown: {},
      split: {},
      logged: [
        "[utopia-edges] it-edges/split: edge_relations read as all statements: validated_by (edges) and violated_by (statements) move together; validated_by (edges) is ahead of covers (statements)",
      ],
    });
    warn.mockRestore();
  });
});
