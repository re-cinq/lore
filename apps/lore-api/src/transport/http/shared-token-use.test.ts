import { describe, expect, it } from "vitest";
import {
  recordSharedTokenUse,
  sharedTokenReadiness,
  startSharedTokenWindow,
} from "./shared-token-use.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_0 = new Date("2026-11-01T00:00:00.000Z");
const at = (days: number) => new Date(DAY_0.getTime() + days * DAY_MS);

function recordingStore() {
  const calls: { sql: string; params: unknown[] }[] = [];
  const store = {
    query: async (sql: string, params: unknown[]) => {
      calls.push({ sql, params });

      return { rows: [] };
    },
  };

  return { calls, store };
}

describe("shared token use recording and readiness", () => {
  it("inserts one row with the time and caller, null caller included", async () => {
    const { calls, store } = recordingStore();

    await recordSharedTokenUse(store, {
      caller: "lore-cli/1",
      githubRepoId: null,
      now: DAY_0,
    });
    await recordSharedTokenUse(store, {
      caller: null,
      githubRepoId: null,
      now: DAY_0,
    });

    expect(calls.map((c) => c.params)).toEqual([
      [DAY_0, "lore-cli/1", null],
      [DAY_0, null, null],
    ]);
    expect(calls[0].sql).toMatch(/insert into lore\.shared_token_uses/i);
  });

  it("is not ready at 29 days and ready at 30 days after the later of start and last use, and a use on day 20 moves readyAt to day 50", () => {
    const base = { startedAt: DAY_0, lastUseAt: null };

    expect(sharedTokenReadiness({ ...base, now: at(29) }).ready).toBe(false);
    expect(sharedTokenReadiness({ ...base, now: at(30) })).toEqual({
      ready: true,
      readyAt: at(30),
    });
    expect(
      sharedTokenReadiness({
        startedAt: DAY_0,
        lastUseAt: at(20),
        now: at(30),
      }),
    ).toEqual({ ready: false, readyAt: at(50) });
  });

  it("restarts the window at start only when heartbeat_at is more than 15 minutes old", async () => {
    const { calls, store } = recordingStore();

    await startSharedTokenWindow(store, DAY_0);

    expect(calls[0].sql).toMatch(/update lore\.shared_token_window/i);
    expect(calls[0].sql).toMatch(/started_at = \$1/);
    expect(calls[0].sql).toMatch(/heartbeat_at < \$2/);
  });

  it("hands the restart the start time and the cutoff 15 minutes before it, then records the heartbeat in a second statement", async () => {
    const { calls, store } = recordingStore();

    await startSharedTokenWindow(store, DAY_0);

    expect(calls.map((call) => call.params)).toEqual([
      [DAY_0, new Date(DAY_0.getTime() - 15 * 60 * 1000)],
      [DAY_0],
    ]);
    expect(calls[1].sql).toMatch(/set heartbeat_at = \$1/i);
  });
});
