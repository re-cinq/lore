import { describe, it, expect } from "vitest";
import {
  expirePastExpiryTokens,
  listMarkedTokens,
  markTokenRevoked,
} from "./installation-token-store.js";

type Call = { sql: string; params: unknown[] };

function fakePool(rows: Record<string, unknown>[]) {
  const calls: Call[] = [];
  const pool = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });

      return { rows, rowCount: rows.length };
    },
  };

  return { pool: pool as never, calls };
}

describe("installation token store settling", () => {
  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-458" })(
    "lists live marked rows, revokes a row by deleting its stored token, and expires past-expiry unrevoked rows the same way",
    async () => {
      const expiresAt = new Date("2030-01-01T00:00:00Z");
      const { pool, calls } = fakePool([
        { id: 7, encrypted_token: "sealed", expires_at: expiresAt },
      ]);
      const marked = await listMarkedTokens(pool);

      await markTokenRevoked(pool, "7");
      const expired = await expirePastExpiryTokens(pool);
      const [list, revoke, expire] = calls.map((call) => call.sql);

      expect({
        marked,
        list: [/state = 'marked'/, /expires_at > NOW\(\)/].map((re) =>
          re.test(list),
        ),
        revokeParams: calls[1].params,
        revoke: [
          /SET state = 'revoked', encrypted_token = NULL/,
          /state = 'marked'/,
        ].map((re) => re.test(revoke)),
        expired,
        expire: [
          /SET state = 'expired', encrypted_token = NULL/,
          /state IN \('minted', 'handed_over', 'marked'\)/,
          /expires_at <= NOW\(\)/,
        ].map((re) => re.test(expire)),
      }).toEqual({
        marked: [{ id: "7", encryptedToken: "sealed", expiresAt }],
        list: [true, true],
        revokeParams: ["7"],
        revoke: [true, true],
        expired: 1,
        expire: [true, true, true],
      });
    },
  );
});
