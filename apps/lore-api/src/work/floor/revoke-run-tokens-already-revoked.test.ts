import { describe, expect, it, vi } from "vitest";
import { sealSecret } from "../../outbound/secret-cipher.js";
import { revokeRunTokensPass } from "./revoke-run-tokens.js";

const KEY = "ab".repeat(32);

describe("revokeRunTokensPass already revoked", () => {
  it("settles a row as revoked when GitHub answers 401", async () => {
    const updatedIds: string[] = [];
    const query = vi.fn(async (sql: string, params?: unknown[]) => {
      if (/^\s*SELECT/i.test(sql)) {
        return {
          rows: [
            {
              id: "1",
              encrypted_token: sealSecret("ghs_dead", KEY),
              expires_at: "2030-01-01T00:00:00.000Z",
            },
          ],
          rowCount: 1,
        };
      }

      if (/SET state = 'revoked'/i.test(sql)) {
        updatedIds.push(String(params?.[0]));
      }

      return { rows: [], rowCount: 0 };
    });
    const revoke = vi.fn(async () => {
      throw Object.assign(new Error("Bad credentials"), { status: 401 });
    });

    await revokeRunTokensPass({ query } as never, {
      revoke,
      encryptionKey: KEY,
    });

    expect(updatedIds).toEqual(["1"]);
  });

  it.each([
    ["403 Forbidden", 403],
    ["404 Not Found", 404],
    ["a status that is not a number", "401"],
  ])(
    "leaves a row marked and writes nothing when GitHub answers %s",
    async (_label, status) => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const writes: string[] = [];
      const query = vi.fn(async (sql: string) => {
        if (/^\s*SELECT/i.test(sql)) {
          return {
            rows: [
              {
                id: "2",
                encrypted_token: sealSecret("ghs_live", KEY),
                expires_at: "2030-01-01T00:00:00.000Z",
              },
            ],
            rowCount: 1,
          };
        }

        if (/SET state = 'revoked'|DELETE/i.test(sql)) {
          writes.push(sql);
        }

        return { rows: [], rowCount: 0 };
      });
      const revoke = vi.fn(async () => {
        throw Object.assign(new Error("refused"), { status });
      });

      await revokeRunTokensPass({ query } as never, {
        revoke,
        encryptionKey: KEY,
      });

      expect({ revokeCalls: revoke.mock.calls.length, writes }).toEqual({
        revokeCalls: 1,
        writes: [],
      });
    },
  );
});
