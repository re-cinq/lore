import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { describe, expect, it, vi } from "vitest";
import {
  MARK_RUN_TOKENS_INTERVAL_MS,
  markRunTokensPass,
  startMarkRunTokensWorker,
} from "./mark-run-tokens.js";

function dbWith(runIds: string[]) {
  const marked: string[] = [];
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    if (/^\s*SELECT/i.test(sql)) {
      return { rows: runIds.map((run_id) => ({ run_id })), rowCount: 0 };
    }
    marked.push(String(params?.[0]));

    return { rows: [], rowCount: 1 };
  });

  return { db: { query } as never, marked };
}

describe("markRunTokensPass", () => {
  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-481" })(
    "marks ended and unknown runs, leaves active runs and unreachable lookups",
    async () => {
      const { db, marked } = dbWith(["ended", "unknown", "active", "down"]);
      const get = vi.fn(async (id: string) => {
        enforceTrue(id !== "down", Error, "floor unreachable");

        if (id === "unknown") {
          return null;
        }

        return { run: { finishedAt: id === "ended" ? "t" : null } };
      });

      vi.spyOn(console, "warn").mockImplementation(() => {});
      await markRunTokensPass(db, { runs: { get } } as never);

      expect(marked).toEqual(["ended", "unknown"]);
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-455" })(
    "starts no second pass while the previous one is still waiting on the floor",
    async () => {
      vi.useFakeTimers();

      try {
        const { db, marked } = dbWith(["slow"]);
        const asked: string[] = [];
        let releaseFirst: () => void = () => {};
        const get = vi.fn((id: string) => {
          asked.push(id);

          if (asked.length === 1) {
            return new Promise<{ run: { finishedAt: null } }>((resolve) => {
              releaseFirst = () => resolve({ run: { finishedAt: null } });
            });
          }

          return Promise.resolve({ run: { finishedAt: "t" } });
        });
        const stop = startMarkRunTokensWorker(
          () => db,
          () => ({ runs: { get } }) as never,
        );

        await vi.advanceTimersByTimeAsync(MARK_RUN_TOKENS_INTERVAL_MS * 3);
        expect({ asked: [...asked], marked: [...marked] }).toEqual({
          asked: ["slow"],
          marked: [],
        });

        releaseFirst();
        await vi.advanceTimersByTimeAsync(MARK_RUN_TOKENS_INTERVAL_MS);
        stop();

        expect({ asked, marked }).toEqual({
          asked: ["slow", "slow"],
          marked: ["slow"],
        });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-455" })(
    "asks the floor about nothing while no pool is available, and stops ticking after stop",
    async () => {
      vi.useFakeTimers();

      try {
        let activeDb: Parameters<typeof markRunTokensPass>[0] | null = null;
        const asked: string[] = [];
        const get = vi.fn(async (id: string) => {
          asked.push(id);

          return null;
        });
        const stop = startMarkRunTokensWorker(
          () => activeDb,
          () => {
            enforceTrue(activeDb !== null, Error, "floor requested without db");

            return { runs: { get } } as never;
          },
        );

        await vi.advanceTimersByTimeAsync(MARK_RUN_TOKENS_INTERVAL_MS * 2);
        expect(asked).toEqual([]);

        const { db, marked } = dbWith(["ended"]);

        activeDb = db;
        await vi.advanceTimersByTimeAsync(MARK_RUN_TOKENS_INTERVAL_MS);
        stop();
        await vi.advanceTimersByTimeAsync(MARK_RUN_TOKENS_INTERVAL_MS * 2);

        expect({ asked, marked }).toEqual({
          asked: ["ended"],
          marked: ["ended"],
        });
      } finally {
        vi.useRealTimers();
      }
    },
  );
});
