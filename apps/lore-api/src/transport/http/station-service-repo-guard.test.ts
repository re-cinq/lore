import { describe, it, expect, vi, afterEach } from "vitest";
import { createHash } from "node:crypto";
import Hapi from "@hapi/hapi";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { bearerScope, registerBearerScope } from "./bearer-scope.js";
import {
  onboardedRepoLevel,
  registerOnboardedRepoGuard,
  stationServiceRepoLevel,
} from "./onboarded-repo-guard.js";

const LEGACY = "legacy-service-token";
const COMMENTS_PATH = "/api/repos/{owner}/{repo}/issues/{number}/comments";
const sha256 = (token: string) =>
  createHash("sha256").update(token).digest("hex");

function lore(onboardedRepos: string[]) {
  const pool = makePool();
  const server = Hapi.server();
  const askedOnboarded: string[] = [];
  const handled: string[] = [];

  process.env.LORE_INGEST_TOKEN = LEGACY;
  pool.query.mockImplementation(async (_sql: string, [hash]: string[]) => ({
    rows: [
      hash === sha256("minted-token")
        ? { scopes: ["read"], kind: "service", login: null, repos: [] }
        : {
            scopes: ["read"],
            kind: "user",
            github_id: "4242",
            login: "person",
            repos: [],
            startedAt: new Date("2026-10-28T10:00:00Z"),
            expiresAt: null,
          },
    ],
  }));
  registerBearerScope(server, () => pool as never);
  registerOnboardedRepoGuard(server, async (repo) => {
    askedOnboarded.push(repo);

    return onboardedRepos.includes(repo);
  });
  server.route([
    {
      method: "GET",
      path: COMMENTS_PATH,
      options: { ...bearerScope("read"), ...stationServiceRepoLevel("read") },
      handler: (request) => {
        handled.push(request.params.repo);

        return { comments: [] };
      },
    },
    {
      method: "GET",
      path: "/api/repos/{owner}/{repo}/ci",
      options: { ...bearerScope("read"), ...onboardedRepoLevel("read") },
      handler: () => ({}),
    },
  ]);

  return {
    askedOnboarded,
    handled,
    get: (url: string, token: string) =>
      server.inject({ url, headers: { authorization: `Bearer ${token}` } }),
  };
}

describe("the station-service repository guard", () => {
  afterEach(() => vi.restoreAllMocks());

  it("answers a minted token 404 repository not found for other/secret, which is not onboarded, and runs no handler", async () => {
    const { get, handled } = lore(["acme/app"]);
    const res = await get(
      "/api/repos/other/secret/issues/12/comments",
      "minted-token",
    );

    expect({
      status: res.statusCode,
      body: JSON.parse(res.payload),
      handled,
    }).toEqual({
      status: 404,
      body: { error: "repository not found" },
      handled: [],
    });
  });

  it("logs one line naming the method and path template, not the token or repository, for a minted token on other/secret", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await lore(["acme/app"]).get(
      "/api/repos/other/secret/issues/12/comments",
      "minted-token",
    );

    expect(warn.mock.calls).toEqual([
      [
        `[station-service] refused 404 repo_not_onboarded for GET ${COMMENTS_PATH}`,
      ],
    ]);
  });

  it("answers a minted token 200 for acme/app, which is onboarded", async () => {
    const { get, handled } = lore(["acme/app"]);
    const res = await get(
      "/api/repos/acme/app/issues/12/comments",
      "minted-token",
    );

    expect({ status: res.statusCode, handled }).toEqual({
      status: 200,
      handled: ["app"],
    });
  });

  it("passes a person and the ingest token on other/secret with no onboarded lookup", async () => {
    const { get, askedOnboarded } = lore(["acme/app"]);
    const url = "/api/repos/other/secret/issues/12/comments";
    const statuses = [
      (await get(url, "ana-session")).statusCode,
      (await get(url, LEGACY)).statusCode,
    ];

    expect({ statuses, askedOnboarded }).toEqual({
      statuses: [200, 200],
      askedOnboarded: [],
    });
  });

  it("keeps answering 404 repo_not_onboarded to the ingest token on a route declared onboardedRepoLevel", async () => {
    const res = await lore(["acme/app"]).get(
      "/api/repos/other/secret/ci",
      LEGACY,
    );

    expect({ status: res.statusCode, body: JSON.parse(res.payload) }).toEqual({
      status: 404,
      body: { error: "repository not onboarded", code: "repo_not_onboarded" },
    });
  });
});
