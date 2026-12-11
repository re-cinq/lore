import { describe, expect, it } from "vitest";
import type { Pool } from "pg";
import {
  beginProbe,
  endProbe,
  pendingProbes,
  probeStamp,
  stateText,
  swapProbe,
} from "./lag-probes.js";

const POSTED = Date.parse("2026-12-11T09:15:02.123Z");
const LEASE = POSTED + 300_000;

function poolAnswering(rows: unknown[]) {
  const issued: Array<{ sql: string; params: unknown[] }> = [];
  const pool = {
    query: async (sql: string, params: unknown[]) => {
      issued.push({ sql, params });

      return { rows, rowCount: rows.length };
    },
  } as unknown as Pool;

  return { issued, pool };
}

describe("probeStamp", () => {
  it("names the trigger and the post's time", () => {
    expect(probeStamp("lore-tests", POSTED)).toBe(
      "lore-tests@2026-12-11T09:15:02.123Z",
    );
  });
});

describe("beginProbe", () => {
  const probe = {
    repo: "Org/Repo",
    stamp: "lore-ingest@2026-12-11T09:15:02.123Z",
    postedAt: POSTED,
    leaseUntil: LEASE,
  };

  it("inserts the probe as not sent and held, keyed by the lower-cased repo, doing nothing on a row already there, and is true when the row was inserted", async () => {
    const { issued, pool } = poolAnswering([{ repo: "org/repo" }]);

    expect(await beginProbe(pool, probe)).toBe(true);
    expect(issued[0]).toMatchObject({
      sql: expect.stringMatching(
        /VALUES \(lower\(\$1\)[\s\S]*ON CONFLICT \(repo, kind\) DO NOTHING/,
      ),
      params: [
        "Org/Repo",
        "utopia-lag-probe",
        JSON.stringify({
          repo: "Org/Repo",
          stamp: probe.stamp,
          sent: false,
          leaseUntil: LEASE,
        }),
        POSTED,
      ],
    });
  });

  it("is false when the repo's earlier probe still holds the row", async () => {
    const { pool } = poolAnswering([]);

    expect(await beginProbe(pool, probe)).toBe(false);
  });
});

describe("pendingProbes", () => {
  it("reads the repo as the post named it, the stamp, the send state and the trigger lore-tests back from the row", async () => {
    const state = stateText({
      repo: "Org/Repo",
      stamp: "lore-tests@2026-12-11T09:15:02.123Z",
      sent: false,
      leaseUntil: LEASE,
    });
    const { pool } = poolAnswering([{ state, postedAt: POSTED }]);

    expect(await pendingProbes(pool)).toEqual([
      {
        repo: "Org/Repo",
        stamp: "lore-tests@2026-12-11T09:15:02.123Z",
        sent: false,
        leaseUntil: LEASE,
        postedAt: POSTED,
        trigger: "lore-tests",
      },
    ]);
  });
});

describe("swapProbe", () => {
  it("sets the state only where the row still holds the state the caller read, and is false when it changed since", async () => {
    const from = { repo: "Org/Repo", stamp: "s", sent: false, leaseUntil: 0 };
    const to = { ...from, leaseUntil: LEASE };
    const { issued, pool } = poolAnswering([]);

    expect(await swapProbe(pool, from, to)).toBe(false);
    expect(issued[0]).toMatchObject({
      sql: expect.stringMatching(/repo = lower\(\$1\)[\s\S]*commit_sha = \$3/),
      params: ["Org/Repo", "utopia-lag-probe", stateText(from), stateText(to)],
    });
  });
});

describe("endProbe", () => {
  it("deletes the row only while it still holds the state the caller read, and is false when no row was left to delete", async () => {
    const state = { repo: "o/r", stamp: "s", sent: false, leaseUntil: LEASE };
    const { issued, pool } = poolAnswering([]);

    expect(await endProbe(pool, state)).toBe(false);
    expect(issued[0]).toMatchObject({
      sql: expect.stringMatching(/repo = lower\(\$1\)[\s\S]*commit_sha = \$3/),
      params: ["o/r", "utopia-lag-probe", stateText(state)],
    });
  });
});
