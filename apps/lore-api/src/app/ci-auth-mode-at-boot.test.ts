import { describe, it, expect } from "vitest";
import type { Pool } from "pg";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { enforceCiAuthModeRows } from "./ci-auth-mode-at-boot.js";

function poolWithMismatch(rows: { full_name: string }[]) {
  const pool = makePool();

  pool.query.mockResolvedValue({ rows });

  return pool;
}

describe("enforceCiAuthModeRows", () => {
  // eslint-disable-next-line re-lint/max-comment-lines
  // lore:validates specs/machine-callers-own-credentials/spec.md#FR-485
  it("refuses a row holding the other mode, naming the setting and the first such repository", async () => {
    const pool = poolWithMismatch([{ full_name: "acme/one" }]);

    await expect(
      enforceCiAuthModeRows(pool as unknown as Pool, "token"),
    ).rejects.toThrow(/LORE_CI_IDENTITY_TOKENS.*acme\/one/);
    expect(pool.query.mock.calls[0][1]).toEqual(["token"]);
  });

  it("starts when no row holds a mode other than the configured one", async () => {
    const pool = poolWithMismatch([]);

    await expect(
      enforceCiAuthModeRows(pool as unknown as Pool, "identity"),
    ).resolves.toBeUndefined();
  });
});
