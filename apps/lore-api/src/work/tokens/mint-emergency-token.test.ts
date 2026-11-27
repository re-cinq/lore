import type { PgPool } from "@re-cinq/lore-shared";
import { describe, expect, it } from "vitest";
import { mintEmergencyToken } from "./mint-emergency-token.js";

const NOW = new Date("2026-11-27T10:00:00.000Z");

describe("mintEmergencyToken", () => {
  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-128" })(
    "expires a token after the lifetime named, not the default",
    async () => {
      const calls: unknown[][] = [];
      const pool = {
        query: (_sql: string, params: unknown[]) => {
          calls.push(params);

          return Promise.resolve({
            rows: [{ id: "t1", name: "n", scopes: ["admin"], created_at: "x" }],
          });
        },
      } as unknown as PgPool;

      await mintEmergencyToken(pool, {
        operator: " bob ",
        lifetimeHours: 2,
        now: NOW,
      });

      expect({
        createdBy: calls[0][3],
        expiresAt: (calls[0][4] as Date).toISOString(),
      }).toEqual({ createdBy: "bob", expiresAt: "2026-11-27T12:00:00.000Z" });
    },
  );
});

describe("mintEmergencyToken refusals", () => {
  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-195" })(
    "refuses a negative, non-numeric or infinite lifetime and inserts nothing",
    async () => {
      const calls: unknown[][] = [];
      const pool = {
        query: (_sql: string, params: unknown[]) => {
          calls.push(params);

          return Promise.resolve({
            rows: [{ id: "t1", name: "n", scopes: ["admin"], created_at: "x" }],
          });
        },
      } as unknown as PgPool;
      const lifetimes = [-1, Number("abc"), Number.POSITIVE_INFINITY];

      const outcomes = await Promise.all(
        lifetimes.map((lifetimeHours) =>
          mintEmergencyToken(pool, {
            operator: "alice",
            lifetimeHours,
            now: NOW,
          }).then(
            () => "minted",
            (err: unknown) => (err instanceof Error ? err.message : "refused"),
          ),
        ),
      );

      expect({ outcomes, inserted: calls.length }).toEqual({
        outcomes: [
          "an emergency token must carry an expiry",
          "an emergency token must carry an expiry",
          "an emergency token must carry an expiry",
        ],
        inserted: 0,
      });
    },
  );
});
