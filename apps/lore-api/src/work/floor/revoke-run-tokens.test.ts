import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { describe, expect, it, vi } from "vitest";
import { sealSecret } from "../../outbound/secret-cipher.js";
import {
  revokeRunTokensPass,
  revokeSeamsFromEnv,
} from "./revoke-run-tokens.js";

const KEY = "ab".repeat(32);
const EXPIRES_AT = "2030-01-01T00:00:00.000Z";

function dbWithMarked(tokens: Record<string, string>, failRevokeId?: string) {
  const updatedIds: string[] = [];
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    if (/^\s*SELECT/i.test(sql)) {
      return {
        rows: Object.entries(tokens).map(([id, token]) => ({
          id,
          encrypted_token: sealSecret(token, KEY),
          expires_at: EXPIRES_AT,
        })),
        rowCount: 0,
      };
    }

    if (/SET state = 'revoked'/i.test(sql)) {
      enforceTrue(params?.[0] !== failRevokeId, Error, "db down");
      updatedIds.push(String(params?.[0]));
    }

    return { rows: [], rowCount: 0 };
  });

  return { db: { query } as never, updatedIds };
}

describe("revokeRunTokensPass", () => {
  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-457" })(
    "revokes each marked token with its own value and leaves a row GitHub did not confirm for the next pass",
    async () => {
      const { db, updatedIds } = dbWithMarked({
        "1": "ghs_ok",
        "2": "ghs_down",
      });
      const revoke = vi.fn(async (token: string) => {
        enforceTrue(token !== "ghs_down", Error, "503");
      });

      vi.spyOn(console, "warn").mockImplementation(() => {});
      await revokeRunTokensPass(db, { revoke, encryptionKey: KEY });

      expect(revoke.mock.calls.map(([token]) => token)).toEqual([
        "ghs_ok",
        "ghs_down",
      ]);
      expect(updatedIds).toEqual(["1"]);
    },
  );
});

describe("revokeRunTokensPass refusals", () => {
  it("never sends a stored token it cannot open, writes nothing for it, and still revokes the rest", async () => {
    const updatedIds: string[] = [];
    const query = vi.fn(async (sql: string, params?: unknown[]) => {
      if (/^\s*SELECT/i.test(sql)) {
        return {
          rows: [
            { id: "1", encrypted_token: "not-sealed", expires_at: EXPIRES_AT },
            {
              id: "2",
              encrypted_token: sealSecret("ghs_other_key", "cd".repeat(32)),
              expires_at: EXPIRES_AT,
            },
            {
              id: "3",
              encrypted_token: sealSecret("ghs_ok", KEY),
              expires_at: EXPIRES_AT,
            },
          ],
          rowCount: 3,
        };
      }

      if (/SET state = 'revoked'/i.test(sql)) {
        updatedIds.push(String(params?.[0]));
      }

      return { rows: [], rowCount: 0 };
    });
    const revoke = vi.fn(async (_token: string) => {});

    vi.spyOn(console, "warn").mockImplementation(() => {});
    await revokeRunTokensPass({ query } as never, {
      revoke,
      encryptionKey: KEY,
    });

    expect({
      sent: revoke.mock.calls.map(([token]) => token),
      updatedIds,
    }).toEqual({ sent: ["ghs_ok"], updatedIds: ["3"] });
  });

  it("goes on to the next token when recording a confirmed revocation fails", async () => {
    const { db, updatedIds } = dbWithMarked(
      { "1": "ghs_a", "2": "ghs_b" },
      "1",
    );
    const revoke = vi.fn(async (_token: string) => {});

    vi.spyOn(console, "warn").mockImplementation(() => {});
    await revokeRunTokensPass(db, { revoke, encryptionKey: KEY });

    expect({
      sent: revoke.mock.calls.map(([token]) => token),
      updatedIds,
    }).toEqual({ sent: ["ghs_a", "ghs_b"], updatedIds: ["2"] });
  });
});

describe("revokeSeamsFromEnv", () => {
  it("gives no seams, so no pass runs, when LORE_USER_TOKEN_ENCRYPTION_KEY is unset or empty", () => {
    expect([
      revokeSeamsFromEnv({}),
      revokeSeamsFromEnv({ LORE_USER_TOKEN_ENCRYPTION_KEY: "" }),
    ]).toEqual([null, null]);
  });
});
