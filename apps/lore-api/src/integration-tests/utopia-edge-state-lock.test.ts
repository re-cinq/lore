import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import pg from "pg";
import {
  coverageWriteLedger,
  withDocEdgeWriteLock,
} from "../work/utopia/test-coverage/coverage-write-ledger.js";
import {
  changeEdgeStates,
  storedEdgeStates,
} from "../outbound/utopia/edge-states.js";

const OWNER = "it-statelock";
const REPO = `${OWNER}/Repo`;

const settle = () => new Promise((resolve) => setTimeout(resolve, 250));

type Gate = ReturnType<typeof gate>;

function gate() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });

  return { open, opened };
}

describe("a repository's edge-state lock", () => {
  let pool: pg.Pool;

  beforeAll(() => {
    pool = new pg.Pool({
      host: process.env.LORE_DB_HOST || "localhost",
      port: parseInt(process.env.LORE_DB_PORT || "5432"),
      database: process.env.LORE_DB_NAME || "lore",
      user: process.env.LORE_DB_USER || "lore",
      password: process.env.LORE_DB_PASSWORD || "test",
    });
  });

  beforeEach(async () => {
    await pool.query("DELETE FROM lore.repos WHERE owner = $1", [OWNER]);
    await pool.query(
      "INSERT INTO lore.repos (owner, name, full_name, settings) VALUES ($1, $2, $3, $4)",
      [OWNER, "Repo", REPO, { utopia: { kb_id: "kb-1" } }],
    );
  });

  afterAll(async () => {
    await pool?.query("DELETE FROM lore.repos WHERE owner = $1", [OWNER]);
    await pool?.end();
  });

  const changeWhileHeld = async (
    hold: (entered: () => void, done: Promise<void>) => Promise<unknown>,
  ) => {
    const steps: string[] = [];
    const entered = gate();
    const done = gate();
    const write = hold(
      entered.open,
      done.opened.then(() => {
        steps.push("write ends");
      }),
    );

    try {
      await entered.opened;
      const change = changeEdgeStates(pool, "IT-STATELOCK/repo", {
        covers: "draining",
      }).then(() => steps.push("state changed"));

      await settle();
      steps.push(
        `stored ${JSON.stringify(await storedEdgeStates(pool, REPO))}`,
      );
      done.open();
      await change;
    } finally {
      done.open();
      await write;
    }

    return steps;
  };

  it("holds a change of it-statelock/Repo's states until a document's edge write that read them shared is done", async () => {
    const read: string[] = [];
    const steps = await changeWhileHeld((entered, done) =>
      withDocEdgeWriteLock(
        pool,
        "it-statelock/repo",
        "specs/a/spec.md",
        async (_check, ledger) => {
          read.push(JSON.stringify([...(await ledger.edgePhases!())]));
          entered();
          await done;
        },
      ),
    );

    expect({ read, steps }).toEqual({
      read: ["[]"],
      steps: ["stored {}", "write ends", "state changed"],
    });
  });

  it("holds a change of it-statelock/Repo's states until a test file's write that reads no state, as a deleted file's set deletes, is done", async () => {
    const steps = await changeWhileHeld((entered, done) =>
      coverageWriteLedger(REPO, pool).withTestFileWrite!(
        "test:src/gone.test.ts",
        async (locked) => {
          entered();
          await done;
          await locked.record("/edge-sets:test:src/gone.test.ts", []);
        },
      ),
    );

    expect(steps).toEqual(["stored {}", "write ends", "state changed"]);
  });

  it("lets the edge writes of two documents of it-statelock/Repo hold its state lock shared at once", async () => {
    const entered = { a: gate(), b: gate() };
    const stop = gate();
    const seen = { inside: 0, most: 0 };
    const writeOf = (path: string, mine: Gate, other: Gate) =>
      withDocEdgeWriteLock(pool, REPO, path, async () => {
        seen.inside += 1;
        seen.most = Math.max(seen.most, seen.inside);
        mine.open();
        await Promise.race([other.opened, stop.opened]);
        seen.inside -= 1;
      });
    const writes = [
      writeOf("specs/a/spec.md", entered.a, entered.b),
      writeOf("specs/b/spec.md", entered.b, entered.a),
    ];

    try {
      await Promise.race([
        Promise.all([entered.a.opened, entered.b.opened]),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
    } finally {
      stop.open();
      await Promise.all(writes);
    }

    expect(seen.most).toBe(2);
  });

  it("gives a test file's write after a change the new states of it-statelock/Repo, and refuses impossible states, changing nothing", async () => {
    await changeEdgeStates(pool, REPO, { covers: "writing" });
    const refused = await changeEdgeStates(pool, REPO, {
      validated_by: "edges",
    }).catch((error: Error) => error.message);
    const ledger = coverageWriteLedger("IT-STATELOCK/REPO", pool);
    const phases = await ledger.withTestFileWrite!(
      "test:src/a.test.ts",
      async (locked) => [...(await locked.edgePhases!())],
    );

    expect({ phases, refused }).toEqual({
      phases: [["covers", "edges"]],
      refused: `${REPO}: validated_by (edges) and violated_by (statements) move together; validated_by (edges) is ahead of covers (statements)`,
    });
  });

  it("refuses a change of states for a name two rows of lore.repos hold apart only in case, changing neither", async () => {
    await pool.query(
      "INSERT INTO lore.repos (owner, name, full_name, settings) VALUES ($1, $2, $3, $4)",
      [OWNER, "repo", `${OWNER}/repo`, { utopia: { kb_id: "kb-2" } }],
    );
    const refused = await changeEdgeStates(pool, REPO, {
      covers: "draining",
    }).catch((error: Error) => error.message);
    const { rows } = await pool.query<{ states: unknown }>(
      "SELECT settings->'utopia'->'edge_relations' AS states FROM lore.repos WHERE owner = $1",
      [OWNER],
    );

    expect({ refused, rows }).toEqual({
      refused: `${REPO} names 2 repositories apart only in case; no state was changed`,
      rows: [{ states: null }, { states: null }],
    });
  });

  it("writes the states of a repo whose utopia block is JSON null into a new block, keeping its other settings", async () => {
    await pool.query(
      "UPDATE lore.repos SET settings = $2 WHERE full_name = $1",
      [REPO, { utopia: null, team_note: "kept" }],
    );
    await changeEdgeStates(pool, REPO, { covers: "draining" });
    const { rows } = await pool.query<{ settings: unknown }>(
      "SELECT settings FROM lore.repos WHERE full_name = $1",
      [REPO],
    );

    expect(rows[0]?.settings).toEqual({
      team_note: "kept",
      utopia: { edge_relations: { covers: "draining" } },
    });
  });
});
