import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import Hapi from "@hapi/hapi";
import { InMemoryAudit } from "@re-cinq/lore-shared/project/audit/audit-memory.js";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const asked: string[] = [];
const COMMENT = {
  id: 7,
  author: { login: "lore[bot]", id: 99 },
  body: "first",
  createdAt: "2026-12-01T10:00:00Z",
  updatedAt: "2026-12-01T10:05:00Z",
};
const facade = {
  failWith: null as Error | null,
};

vi.mock("../../../outbound/project-boot.js", () => {
  const record = async (entry: string) => {
    asked.push(entry);

    if (facade.failWith) {
      throw facade.failWith;
    }
  };

  return {
    projectFor: async (repo: string) => ({
      issues: {
        addLabel: (n: number, label: string) =>
          record(`addLabel:${repo}:${n}:${label}`),
        removeLabel: (n: number, label: string) =>
          record(`removeLabel:${repo}:${n}:${label}`),
        everyComment: async (n: number) => {
          await record(`everyComment:${repo}:${n}`);

          return [COMMENT];
        },
        comment: async (n: number, body: string) => {
          await record(`comment:${repo}:${n}:${body}`);

          return { id: 31, url: "https://github.com/acme/app/issues/12#c31" };
        },
        canWrite: async (login: string) => {
          await record(`canWrite:${repo}:${login}`);

          return login === "octocat";
        },
      },
    }),
  };
});

import { storyIssueRoutes } from "./story-issue-routes.js";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { zodFailAction } from "../../http/zod-validate.js";
import { repoDeclarationOf } from "../../http/repo-declaration.js";

const sha256 = (token: string) =>
  createHash("sha256").update(token).digest("hex");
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
      hash === sha256(MINTED)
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
  server.route(storyIssueRoutes(audit));

  return {
    audit,
    server,
    call: async (
      method: "GET" | "POST" | "DELETE",
      url: string,
      payload?: object,
      token = LEGACY,
    ) => {
      const res = await server.inject({
        method,
        url,
        payload,
        headers: { authorization: `Bearer ${token}` },
      });

      return { status: res.statusCode, body: JSON.parse(res.payload) };
    },
  };
}

const BASE = "/api/repos/acme/app/issues/12";

describe("story issue routes", () => {
  beforeEach(() => {
    asked.length = 0;
    facade.failWith = null;
  });

  it("answers ok after adding the labels ready and story to acme/app#12", async () => {
    const { call } = lore();
    const res = await call("POST", `${BASE}/labels`, {
      labels: ["ready", "story"],
    });

    expect({ ...res, asked }).toEqual({
      status: 200,
      body: { ok: true },
      asked: ["addLabel:acme/app:12:ready", "addLabel:acme/app:12:story"],
    });
  });

  it("answers 400 and adds nothing for an empty label list", async () => {
    const { call } = lore();
    const res = await call("POST", `${BASE}/labels`, { labels: [] });

    expect({ status: res.status, asked }).toEqual({ status: 400, asked: [] });
  });

  it("answers ok after removing the label 'needs review' from acme/app#12", async () => {
    const { call } = lore();
    const res = await call("DELETE", `${BASE}/labels/needs%20review`);

    expect({ ...res, asked }).toEqual({
      status: 200,
      body: { ok: true },
      asked: ["removeLabel:acme/app:12:needs review"],
    });
  });

  it("lists acme/app#12's comments as the facade answers them, a bot's included", async () => {
    const { call } = lore();
    const res = await call("GET", `${BASE}/comments`);

    expect({ ...res, asked }).toEqual({
      status: 200,
      body: { comments: [COMMENT] },
      asked: ["everyComment:acme/app:12"],
    });
  });

  it("answers 404 for the comments of an issue GitHub does not have", async () => {
    facade.failWith = Object.assign(new Error("Not Found"), { status: 404 });
    const { call } = lore();
    const res = await call("GET", `${BASE}/comments`);

    expect({ status: res.status, asked }).toEqual({
      status: 404,
      asked: ["everyComment:acme/app:12"],
    });
  });

  it("answers the id and url of the comment 'text' added to acme/app#12", async () => {
    const { call } = lore();
    const res = await call("POST", `${BASE}/comments`, { body: "text" });

    expect({ ...res, asked }).toEqual({
      status: 200,
      body: { id: 31, url: "https://github.com/acme/app/issues/12#c31" },
      asked: ["comment:acme/app:12:text"],
    });
  });

  it("answers 400 and comments nothing for an empty comment body", async () => {
    const { call } = lore();
    const res = await call("POST", `${BASE}/comments`, { body: "" });

    expect({ status: res.status, asked }).toEqual({ status: 400, asked: [] });
  });

  it("answers canWrite true for octocat on acme/app", async () => {
    const { call } = lore();
    const res = await call(
      "GET",
      "/api/repos/acme/app/collaborators/octocat/permission",
    );

    expect({ ...res, asked }).toEqual({
      status: 200,
      body: { login: "octocat", canWrite: true },
      asked: ["canWrite:acme/app:octocat"],
    });
  });

  it("answers canWrite false for the reader hubot on acme/app", async () => {
    const { call } = lore();
    const res = await call(
      "GET",
      "/api/repos/acme/app/collaborators/hubot/permission",
    );

    expect({ ...res, asked }).toEqual({
      status: 200,
      body: { login: "hubot", canWrite: false },
      asked: ["canWrite:acme/app:hubot"],
    });
  });

  it("declares every route with the station-service guard at its scope's level", () => {
    const declared = lore()
      .server.table()
      .map((route) => ({
        route: `${route.method.toUpperCase()} ${route.path}`,
        declaration: repoDeclarationOf({ route }),
      }))
      .sort((a, b) => a.route.localeCompare(b.route));

    expect(declared).toEqual(
      [
        ...[
          ["POST", "/api/repos/{owner}/{repo}/issues/{number}/labels", "write"],
          [
            "DELETE",
            "/api/repos/{owner}/{repo}/issues/{number}/labels/{label}",
            "write",
          ],
          ["GET", "/api/repos/{owner}/{repo}/issues/{number}/comments", "read"],
          [
            "POST",
            "/api/repos/{owner}/{repo}/issues/{number}/comments",
            "write",
          ],
          [
            "GET",
            "/api/repos/{owner}/{repo}/collaborators/{login}/permission",
            "read",
          ],
        ].map(([method, path, level]) => ({
          route: `${method} ${path}`,
          declaration: {
            level,
            source: { from: "path" },
            mintedOnboarded: true,
          },
        })),
      ].sort((a, b) => a.route.localeCompare(b.route)),
    );
  });

  describe("audit of a minted token's writes", () => {
    const WRITES: [string, "POST" | "DELETE", string, object?][] = [
      [
        "POST /api/repos/{owner}/{repo}/issues/{number}/labels",
        "POST",
        `${BASE}/labels`,
        { labels: ["ready"] },
      ],
      [
        "DELETE /api/repos/{owner}/{repo}/issues/{number}/labels/{label}",
        "DELETE",
        `${BASE}/labels/ready`,
      ],
      [
        "POST /api/repos/{owner}/{repo}/issues/{number}/comments",
        "POST",
        `${BASE}/comments`,
        { body: "text" },
      ],
    ];

    it.each(WRITES)(
      "writes one github_write entry for acme-stations on %s",
      async (route, method, url, payload) => {
        const { call, audit } = lore();

        await call(method, url, payload, MINTED);

        expect(audit.entries).toEqual([
          {
            event_type: "github_write",
            repo: "acme/app",
            actor: "token:acme-stations",
            payload: { route, target: "issue 12" },
          },
        ]);
      },
    );

    it.each(WRITES)(
      "writes no entry when the facade fails on %s",
      async (_route, method, url, payload) => {
        facade.failWith = new Error("boom");
        const { call, audit } = lore();

        await call(method, url, payload, MINTED);

        expect(audit.entries).toEqual([]);
      },
    );

    it("writes no entry for a caller that is not a minted token", async () => {
      const { call, audit } = lore();

      await call("POST", `${BASE}/comments`, { body: "text" });

      expect(audit.entries).toEqual([]);
    });
  });
});
