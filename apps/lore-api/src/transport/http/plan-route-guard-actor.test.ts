import { describe, expect, it } from "vitest";
import Hapi from "@hapi/hapi";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import type { RepoAccess } from "../../work/auth/repo-access.js";
import { bearerScope, registerBearerScope } from "./bearer-scope.js";
import { registerPersonAppClientGuard } from "./person-request-context.js";
import { planRouteGuard } from "./plan-route-guard.js";
import { registerRepoGuard } from "./repo-guard.js";

const ANAS_ROW = {
  scopes: ["admin"],
  kind: "user",
  github_id: "4242",
  login: "ana",
  repos: ["re-cinq/lore"],
  startedAt: new Date("2026-12-21T09:00:00.000Z"),
  expiresAt: null,
};
const GRANT_ROWS: Array<[string, unknown[]]> = [
  ["lore.oauth_exchanged", [{ subjectHash: "subject-hash" }]],
  ["audience IS NOT NULL", [ANAS_ROW]],
];
const OWN_ROWS: Array<[string, unknown[]]> = [["audience IS NULL", [ANAS_ROW]]];
const everyRepoOpen: RepoAccess = { canOpen: async () => true };

describe("a new plan asked for with the token the people gateway got for a person", () => {
  it("reaches the plan route created by that person, whoever the call names", async () => {
    const res = await lore(GRANT_ROWS).inject({
      method: "POST",
      url: "/api/plans",
      headers: { authorization: "Bearer exchanged-token" },
      payload: { repo: "re-cinq/lore", title: "T", createdBy: "ben" },
    });

    expect({ status: res.statusCode, body: JSON.parse(res.payload) }).toEqual({
      status: 200,
      body: { createdBy: "ana" },
    });
  });
});

describe("an approval on Lore's own plan route of a repository", () => {
  it("is recorded under the signed-in person's login for the token the people gateway got for them, whoever the call names", async () => {
    const res = await lore(GRANT_ROWS).inject({
      method: "POST",
      url: "/api/repos/re-cinq/lore/plans/p1/approve",
      headers: { authorization: "Bearer exchanged-token" },
      payload: { approvedBy: "ben" },
    });

    expect({ status: res.statusCode, body: JSON.parse(res.payload) }).toEqual({
      status: 200,
      body: { approvedBy: "ana" },
    });
  });

  it("reopens under the signed-in person's login for the token the people gateway got for them, whoever the call names", async () => {
    const res = await lore(GRANT_ROWS).inject({
      method: "POST",
      url: "/api/repos/re-cinq/lore/plans/p1/reopen",
      headers: { authorization: "Bearer exchanged-token" },
      payload: { reopenedBy: "ben" },
    });

    expect({ status: res.statusCode, body: JSON.parse(res.payload) }).toEqual({
      status: 200,
      body: { reopenedBy: "ana" },
    });
  });

  it("is recorded under the signed-in person's login where their own token writes @me", async () => {
    const res = await lore(OWN_ROWS).inject({
      method: "POST",
      url: "/api/repos/re-cinq/lore/plans/p1/approve",
      headers: { authorization: "Bearer anas-session" },
      payload: { approvedBy: "@me" },
    });

    expect({ status: res.statusCode, body: JSON.parse(res.payload) }).toEqual({
      status: 200,
      body: { approvedBy: "ana" },
    });
  });
});

function lore(rows: Array<[string, unknown[]]>): Hapi.Server {
  const pool = makePool();
  const server = Hapi.server();

  pool.query.mockImplementation(async (sql: string) => ({
    rows: rows.find(([part]) => sql.includes(part))?.[1] ?? [],
  }));
  registerBearerScope(server, () => pool as never);
  registerRepoGuard(server, everyRepoOpen);
  registerPersonAppClientGuard(server);
  server.ext(
    "onPreHandler",
    planRouteGuard(server, async () => "re-cinq/lore"),
  );
  server.route([
    {
      method: "POST",
      path: "/api/plans",
      handler: (request) => ({
        createdBy: (request.payload as { createdBy: string }).createdBy,
      }),
    },
    {
      method: "POST",
      path: "/api/repos/{owner}/{repo}/plans/{id}/approve",
      options: bearerScope("write"),
      handler: (request) => ({
        approvedBy: (request.payload as { approvedBy: string }).approvedBy,
      }),
    },
    {
      method: "POST",
      path: "/api/repos/{owner}/{repo}/plans/{id}/reopen",
      options: bearerScope("write"),
      handler: (request) => ({
        reopenedBy: (request.payload as { reopenedBy: string }).reopenedBy,
      }),
    },
  ]);

  return server;
}
