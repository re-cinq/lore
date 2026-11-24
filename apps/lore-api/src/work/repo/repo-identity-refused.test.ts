import { describe, it, expect } from "vitest";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { repoIdentityRefused, repoOnboarded } from "./repo-identity-refused.js";

describe("repoIdentityRefused", () => {
  // eslint-disable-next-line re-lint/max-comment-lines
  // lore:validates specs/github-decides-repo-access/spec.md#FR-052
  it("refuses a row with no github_id or one whose github_id another row holds, and passes a unique one or an unknown repository", async () => {
    const answers: Record<string, unknown[]> = {
      "acme/unfound": [{ github_id: null, id_count: 0 }],
      "acme/dup": [{ github_id: "5", id_count: 2 }],
      "acme/ok": [{ github_id: "6", id_count: 1 }],
    };
    const pool = makePool();

    pool.__client.query.mockImplementation(
      async (_sql: string, params: string[]) => ({
        rows: answers[params[0]] ?? [],
      }),
    );
    const refused = repoIdentityRefused(() => pool as never);
    const poolWithoutClients = {
      query: async () => ({ rows: [{ github_id: null, id_count: 0 }] }),
    };
    const got = {
      withoutClients: await repoIdentityRefused(
        () => poolWithoutClients as never,
      )("acme/x"),
      unfound: await refused("acme/unfound"),
      dup: await refused("acme/dup"),
      ok: await refused("acme/ok"),
      unknown: await refused("acme/missing"),
    };

    expect(got).toEqual({
      withoutClients: true,
      unfound: true,
      dup: true,
      ok: false,
      unknown: false,
    });
  });

  it("finds a repository onboarded when it has a row in any letter case, and leaves a server with no database to its route", async () => {
    const pool = makePool();

    pool.__client.query.mockImplementation(
      async (_sql: string, params: string[]) => ({
        rows: params[0].toLowerCase() === "acme/app" ? [{ onboarded: 1 }] : [],
      }),
    );
    const onboarded = repoOnboarded(() => pool as never);

    expect({
      held: await onboarded("ACME/App"),
      unknown: await onboarded("e2e-other/unknown-repo"),
      noDatabase: await repoOnboarded(() => null)("e2e-other/unknown-repo"),
    }).toEqual({ held: true, unknown: false, noDatabase: true });
  });
});
