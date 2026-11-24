import { describe, it, expect } from "vitest";
import Hapi from "@hapi/hapi";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { bearerScope, registerBearerScope } from "./bearer-scope.js";
import { registerRepoGuard } from "./repo-guard.js";

const SERVICE = "legacy-service-token";

describe("the repo guard's identity check", () => {
  // eslint-disable-next-line re-lint/max-comment-lines
  // lore:validates specs/github-decides-repo-access/spec.md#FR-052
  it("refuses a service token with 403 on a repository whose row identity is refused, before the route runs", async () => {
    const reached: string[] = [];
    const server = Hapi.server();

    process.env.LORE_INGEST_TOKEN = SERVICE;
    registerBearerScope(server, () => makePool() as never);
    registerRepoGuard(
      server,
      { canOpen: async () => true },
      async (repo) => repo === "acme/unfound",
    );
    server.route({
      method: "POST",
      path: "/api/repos/{owner}/{repo}/commit",
      options: bearerScope("write"),
      handler: (request) => (reached.push(request.params.repo), { ok: true }),
    });
    const call = (url: string) =>
      server.inject({
        method: "POST",
        url,
        headers: { authorization: `Bearer ${SERVICE}` },
      });
    const refused = await call("/api/repos/acme/unfound/commit");
    const resolved = await call("/api/repos/acme/app/commit");

    expect({
      refused: refused.statusCode,
      resolved: resolved.statusCode,
      reached,
    }).toEqual({ refused: 403, resolved: 200, reached: ["app"] });
  });
});
