import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import pg from "pg";
import { buildServer } from "../app/build-server.js";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import {
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const REPO = "test/settings-edge-states";

describe("PUT /api/repos/{owner}/{repo}/settings with a utopia block", () => {
  let pool: pg.Pool;
  const token = process.env.LORE_INGEST_TOKEN;

  const storedWith = (settings: unknown) =>
    pool.query(
      "INSERT INTO lore.repos (owner, name, full_name, settings, github_id) VALUES ('test', 'settings-edge-states', $1, $2, '940002')",
      [REPO, JSON.stringify(settings)],
    );

  const savedUtopia = async (utopia: unknown) => {
    const res = await buildServer(() => pool).inject({
      method: "PUT",
      url: `/api/repos/${REPO}/settings`,
      headers: AUTH,
      payload: JSON.stringify({ settings: { utopia } }),
    });
    const { rows } = await pool.query<{ utopia: unknown }>(
      "SELECT settings->'utopia' AS utopia FROM lore.repos WHERE full_name = $1",
      [REPO],
    );

    await pool.query("DELETE FROM lore.repos WHERE full_name = $1", [REPO]);

    return { status: res.statusCode, utopia: rows[0]?.utopia };
  };

  beforeAll(async () => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    pool = new pg.Pool({
      host: process.env.LORE_DB_HOST || "localhost",
      port: parseInt(process.env.LORE_DB_PORT || "5432"),
      database: process.env.LORE_DB_NAME || "lore",
      user: process.env.LORE_DB_USER || "lore",
      password: process.env.LORE_DB_PASSWORD || "test",
    });
    await pool.query("DELETE FROM lore.repos WHERE full_name = $1", [REPO]);
    setPool(pool);
  });

  afterEach(async () => {
    await pool.query("DELETE FROM lore.repos WHERE full_name = $1", [REPO]);
  });

  afterAll(async () => {
    setPool(null as never);
    process.env.LORE_INGEST_TOKEN = token;
    await pool?.end();
  });

  it("keeps the stored edge states when the settings page saves a utopia block, with other states, as null, or for a repo that has none", async () => {
    const moved = { kb_id: "kb-1", edge_relations: { covers: "writing" } };

    await storedWith({ utopia: moved });
    const replaced = await savedUtopia({
      kb_id: "kb-2",
      edge_relations: { covers: "edges" },
    });

    await storedWith({ utopia: moved });
    const cleared = await savedUtopia(null);

    await storedWith({ utopia: { kb_id: "kb-1" } });
    const named = await savedUtopia({
      kb_id: "kb-1",
      edge_relations: { covers: "edges" },
    });

    expect({ replaced, cleared, named }).toEqual({
      replaced: {
        status: 200,
        utopia: { kb_id: "kb-2", edge_relations: { covers: "writing" } },
      },
      cleared: {
        status: 200,
        utopia: { edge_relations: { covers: "writing" } },
      },
      named: { status: 200, utopia: { kb_id: "kb-1" } },
    });
  });
});
