import Hapi from "@hapi/hapi";
import { describe, it, expect } from "vitest";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import { registerBearerScope } from "../../http/bearer-scope.js";
import {
  githubInstallationsListRoute,
  handleListInstallations,
} from "./list-installations.js";

const INSTALLED_AT = new Date("2026-09-10T20:00:00.000Z");

describe("handleListInstallations", () => {
  it("lists the acme-corp and re-cinq installations in their wire shape, ordered by account login", async () => {
    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);

    await installations.upsert({
      installationId: "81234567",
      accountLogin: "re-cinq",
      accountType: "Organization",
      repositorySelection: "selected",
      suspendedAt: null,
    });
    await installations.upsert({
      installationId: "89990001",
      accountLogin: "acme-corp",
      accountType: "User",
      repositorySelection: "all",
      suspendedAt: null,
    });

    expect(
      await handleListInstallations({ installations, allowlist: [] }),
    ).toEqual({
      code: 200,
      body: [
        {
          connection_state: "connected",
          installation_id: "89990001",
          account_login: "acme-corp",
          account_type: "User",
          repository_selection: "all",
          suspended_at: null,
          installed_at: INSTALLED_AT,
          updated_at: INSTALLED_AT,
        },
        {
          connection_state: "connected",
          installation_id: "81234567",
          account_login: "re-cinq",
          account_type: "Organization",
          repository_selection: "selected",
          suspended_at: null,
          installed_at: INSTALLED_AT,
          updated_at: INSTALLED_AT,
        },
      ],
    });
  });

  it("marks suspended installations and allowlisted organizations without a row as not connected", async () => {
    const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);

    await installations.upsert({
      installationId: "83333333",
      accountLogin: "labs-sandbox",
      accountType: "Organization",
      repositorySelection: "selected",
      suspendedAt: INSTALLED_AT,
    });

    const result = await handleListInstallations({
      installations,
      allowlist: ["labs-sandbox", "pending-org"],
    });

    expect(
      result.body.map((entry) => [entry.account_login, entry.connection_state]),
    ).toEqual([
      ["labs-sandbox", "suspended"],
      ["pending-org", "not_connected"],
    ]);
  });
});

describe("githubInstallationsListRoute", () => {
  it("refuses a request without a bearer token with 401 before reading installations", async () => {
    const pool = makePool();
    const server = Hapi.server();

    registerBearerScope(server, () => pool as never);
    server.route(githubInstallationsListRoute(() => pool as never));

    const res = await server.inject({
      method: "GET",
      url: "/api/github/installations",
    });

    expect(pool.query).not.toHaveBeenCalled();
    expect({ status: res.statusCode, body: res.result }).toEqual({
      status: 401,
      body: { error: "unauthorized" },
    });
  });
});
