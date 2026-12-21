import { afterEach, describe, expect, it, vi } from "vitest";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { resolvePrincipal, validateClientToken } from "./auth.js";
import { ownTokenPrincipal } from "./own-token-principal.js";

const ADMIN_ROW = {
  id: "t1",
  kind: "service",
  scopes: ["admin"],
  startedAt: new Date("2026-12-21T09:00:00.000Z"),
  expiresAt: new Date("2099-01-01T00:00:00.000Z"),
};
const GRANT_ROWS: Array<[string, unknown[]]> = [
  ["lore.oauth_exchanged", [{ subjectHash: "subject-hash" }]],
  ["audience IS NOT NULL", [ADMIN_ROW]],
];
const OWN_ROWS: Array<[string, unknown[]]> = [
  ["audience IS NULL", [ADMIN_ROW]],
];

describe("an entry that authenticates outside the bearer strategy", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("serves the token the people gateway got for a person neither the health route's counters nor the live socket, and a token of the caller's own both", async () => {
    const throughGateway = poolAnswering(GRANT_ROWS);
    const own = poolAnswering(OWN_ROWS);

    expect({
      gatewayProbe: await validateClientToken(
        throughGateway as never,
        "t",
        "read",
      ),
      gatewayPrincipal: ownTokenPrincipal(
        await resolvePrincipal(throughGateway as never, "t"),
      ),
      ownProbe: await validateClientToken(own as never, "t", "read"),
      ownPrincipal: ownTokenPrincipal(await resolvePrincipal(own as never, "t"))
        ?.scopes,
    }).toEqual({
      gatewayProbe: false,
      gatewayPrincipal: null,
      ownProbe: true,
      ownPrincipal: ["admin"],
    });
  });
});

function poolAnswering(answers: Array<[string, unknown[]]>) {
  const pool = makePool();

  pool.query.mockImplementation(async (sql: string) => ({
    rows: answers.find(([part]) => sql.includes(part))?.[1] ?? [],
  }));

  return pool;
}
