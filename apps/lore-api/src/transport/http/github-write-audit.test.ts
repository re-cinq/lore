import { describe, it, expect } from "vitest";
import { InMemoryAudit } from "@re-cinq/lore-shared/project/audit/audit-memory.js";
import type { Principal } from "./auth.js";
import { auditGithubWrite } from "./github-write-audit.js";

const WRITE = {
  repo: "acme/app",
  route: "POST /api/repos/{owner}/{repo}/issues/{number}/comments",
  target: "issue 12",
};

describe("auditGithubWrite", () => {
  it("writes one github_write entry actor token:acme-stations for a minted token named acme-stations", async () => {
    const audit = new InMemoryAudit();
    const principal: Principal = {
      scopes: ["write"],
      user: null,
      tokenHash: "h",
      minted: true,
      tokenName: "acme-stations",
    };

    await auditGithubWrite(audit, principal, WRITE);

    expect(audit.entries).toEqual([
      {
        event_type: "github_write",
        repo: "acme/app",
        actor: "token:acme-stations",
        payload: { route: WRITE.route, target: "issue 12" },
      },
    ]);
  });

  it("writes nothing for a person and for a token that is not minted", async () => {
    const audit = new InMemoryAudit();
    const person: Principal = {
      scopes: ["write"],
      user: {
        githubId: 4242,
        login: "ana",
        name: "Ana",
        avatarUrl: null,
        repos: [],
        startedAt: "2026-10-28T10:00:00.000Z",
        expiresAt: null,
      },
      tokenHash: "h",
    };
    const ingest: Principal = {
      scopes: ["write"],
      user: null,
      tokenHash: null,
    };

    await auditGithubWrite(audit, person, WRITE);
    await auditGithubWrite(audit, ingest, WRITE);

    expect(audit.entries).toEqual([]);
  });
});
