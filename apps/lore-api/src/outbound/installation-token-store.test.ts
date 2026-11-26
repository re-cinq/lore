import { describe, it, expect } from "vitest";
import { openSecret } from "./secret-cipher.js";
import {
  settleHandover,
  storeMintedToken,
} from "./installation-token-store.js";

const KEY = "ab".repeat(32);

type Call = { sql: string; params: unknown[] };

function fakePool() {
  const calls: Call[] = [];
  const events: string[] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      events.push(sql.split(/\s/)[0]);

      return { rows: [{ id: 7 }], rowCount: 1 };
    },
    release: () => events.push("release"),
  };
  const pool = { ...client, connect: async () => client };

  return { pool: pool as never, calls, events };
}

describe("installation token store", () => {
  it("inserts a minted row holding the token sealed, never in plaintext", async () => {
    const { pool, calls } = fakePool();
    const expiresAt = new Date("2030-01-01T00:00:00Z");
    const id = await storeMintedToken(
      pool,
      { runId: "r1", visitId: "v1", token: "ghs_secret", expiresAt },
      KEY,
    );
    const [run, visit, sealed, expires] = calls[0].params as string[];

    expect({
      id,
      run,
      visit,
      expires,
      opened: openSecret(sealed, KEY, "token"),
    }).toEqual({
      id: "7",
      run: "r1",
      visit: "v1",
      expires: expiresAt,
      opened: "ghs_secret",
    });
    expect(calls[0].sql).toContain("'minted'");
    expect(sealed).not.toContain("ghs_secret");
  });

  it("moves the row to handed_over in one transaction when the run is active, and to marked when it is not", async () => {
    const outcomes = [];

    for (const active of [true, false]) {
      const { pool, calls, events } = fakePool();

      outcomes.push({
        outcome: await settleHandover(pool, "7", async () => active),
        state: calls[1].params[1],
        events,
      });
    }

    expect(outcomes).toEqual([
      {
        outcome: "handed_over",
        state: "handed_over",
        events: ["BEGIN", "UPDATE", "COMMIT", "release"],
      },
      {
        outcome: "marked",
        state: "marked",
        events: ["BEGIN", "UPDATE", "COMMIT", "release"],
      },
    ]);
  });
});
