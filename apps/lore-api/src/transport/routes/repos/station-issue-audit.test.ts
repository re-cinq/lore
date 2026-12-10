import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import Hapi from "@hapi/hapi";
import { InMemoryAudit } from "@re-cinq/lore-shared/project/audit/audit-memory.js";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const facade = { failWith: null as Error | null };

vi.mock("../../../outbound/project-boot.js", () => ({
  projectFor: async () => ({
    issues: {
      update: async () => {
        if (facade.failWith) {
          throw facade.failWith;
        }
      },
    },
  }),
}));

import { updateIssueRoute } from "./station-issue-links.js";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { zodFailAction } from "../../http/zod-validate.js";
import { repoDeclarationOf } from "../../http/repo-declaration.js";

const MINTED = "minted-token";
const LEGACY = "legacy-service-token";

function lore() {
  const pool = makePool();
  const audit = new InMemoryAudit();
  const server = Hapi.server({
    routes: { validate: { failAction: zodFailAction } },
  });

  process.env.LORE_INGEST_TOKEN = LEGACY;
  pool.query.mockImplementation(async (_sql: string, [hash]: string[]) => ({
    rows:
      hash === createHash("sha256").update(MINTED).digest("hex")
        ? [
            {
              scopes: ["read", "write"],
              kind: "service",
              name: "acme-stations",
              login: null,
              repos: [],
            },
          ]
        : [],
  }));
  registerBearerScope(server, () => pool as never);
  server.route(updateIssueRoute(audit));

  return {
    audit,
    server,
    patch: (token: string) =>
      server.inject({
        method: "PATCH",
        url: "/api/repos/acme/app/issues/12",
        payload: { title: "New title" },
        headers: { authorization: `Bearer ${token}` },
      }),
  };
}

describe("issue update audit", () => {
  beforeEach(() => {
    facade.failWith = null;
  });

  it("writes one github_write entry for acme-stations after a PATCH of acme/app#12", async () => {
    const { patch, audit } = lore();

    await patch(MINTED);

    expect(audit.entries).toEqual([
      {
        event_type: "github_write",
        repo: "acme/app",
        actor: "token:acme-stations",
        payload: {
          route: "PATCH /api/repos/{owner}/{repo}/issues/{number}",
          target: "issue 12",
        },
      },
    ]);
  });

  it("writes no entry when the update fails", async () => {
    facade.failWith = new Error("boom");
    const { patch, audit } = lore();

    await patch(MINTED);

    expect(audit.entries).toEqual([]);
  });

  it("writes no entry for a caller that is not a minted token", async () => {
    const { patch, audit } = lore();

    await patch(LEGACY);

    expect(audit.entries).toEqual([]);
  });

  it("declares the update with the station-service guard at write level", () => {
    const [route] = lore().server.table();

    expect(repoDeclarationOf({ route })).toEqual({
      level: "write",
      source: { from: "path" },
      mintedOnboarded: true,
    });
  });
});
