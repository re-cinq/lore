import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import Hapi from "@hapi/hapi";
import { InMemoryAudit } from "@re-cinq/lore-shared/project/audit/audit-memory.js";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const asked: string[] = [];
const facade = {
  failWith: null as Error | null,
};

const PULL = {
  repo: "acme/app",
  number: 31,
  title: "Add a",
  branch: "lore/add-a",
  state: "open",
  labels: ["ready"],
  url: "https://github.com/acme/app/pull/31",
  author: "lore-app[bot]",
  draft: true,
  baseBranch: "main",
  headSha: "abc123",
  body: "Adds a",
  createdAt: "2026-12-01T10:00:00Z",
};
const PULL_VIEW = {
  number: 31,
  title: "Add a",
  state: "open",
  branch: "lore/add-a",
  baseBranch: "main",
  headSha: "abc123",
  draft: true,
  url: "https://github.com/acme/app/pull/31",
  author: "lore-app[bot]",
  body: "Adds a",
  createdAt: "2026-12-01T10:00:00Z",
  mergedAt: null,
  closedAt: null,
  labels: ["ready"],
};

vi.mock("../../../outbound/project-boot.js", () => {
  const record = async <T>(entry: string, answer: T): Promise<T> => {
    asked.push(entry);

    if (facade.failWith) {
      throw facade.failWith;
    }

    return answer;
  };

  return {
    projectFor: async (repo: string) => ({
      repo: {
        repository: async () => ({
          defaultBranch: "main",
          visibility: "private",
        }),
        createBranchAt: (name: string, sha: string) =>
          record(`createBranchAt:${repo}:${name}:${sha}`, { name, sha }),
        resetBranch: (
          name: string,
          sha: string,
          {
            expectedSha,
            backupTag,
          }: { expectedSha?: string; backupTag?: string },
        ) =>
          record(
            `resetBranch:${repo}:${name}:${sha}:${expectedSha ?? ""}${backupTag ? `:${backupTag}` : ""}`,
            { name, sha },
          ),
        commitChanges: (branch: string, draft: object) =>
          record(`commitChanges:${repo}:${branch}:${JSON.stringify(draft)}`, {
            sha: "c0ffee",
          }),
      },
      pulls: {
        open: (branch: string, draft: object) =>
          record(`open:${repo}:${branch}:${JSON.stringify(draft)}`, PULL),
        update: (number: number, edit: object) =>
          record(`update:${repo}:${number}:${JSON.stringify(edit)}`, {
            ...PULL,
            number,
          }),
      },
    }),
  };
});

import { gitWriteRoutes } from "./git-write-routes.js";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { zodFailAction } from "../../http/zod-validate.js";
import { repoDeclarationOf } from "../../http/repo-declaration.js";

const sha256 = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const MINTED = "minted-token";
const READER = "reader-token";
const LEGACY = "legacy-service-token";

type Method = "POST" | "PUT" | "PATCH";

function lore() {
  const pool = makePool();
  const audit = new InMemoryAudit();
  const server = Hapi.server({
    routes: { validate: { failAction: zodFailAction } },
  });

  process.env.LORE_INGEST_TOKEN = LEGACY;
  pool.query.mockImplementation(async (_sql: string, [hash]: string[]) => ({
    rows: [MINTED, READER]
      .filter((token) => hash === sha256(token))
      .map((token) => ({
        scopes: token === MINTED ? ["read", "write"] : ["read"],
        kind: "service",
        name: "acme-stations",
        login: null,
        repos: [],
      })),
  }));
  registerBearerScope(server, () => pool as never);
  server.route(gitWriteRoutes(audit));

  return {
    audit,
    server,
    call: async (
      method: Method,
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

const GIT = "/api/repos/acme/app/git";
const SHA = "1111111111111111111111111111111111111111";
const CONFLICT = () => Object.assign(new Error("Conflict"), { status: 409 });

const ALL_KINDS = [
  { path: "src/a.ts", mode: "100644", text: "export const a = 1;\n" },
  { path: "bin/run", mode: "100755", base64: "IyEvYmluL3No" },
  { path: "link", mode: "120000", text: "src/a.ts" },
  { path: "vendor/lib", mode: "160000", sha: SHA },
  { path: "old.txt", delete: true },
];

describe("git write routes", () => {
  beforeEach(() => {
    asked.length = 0;
    facade.failWith = null;
  });

  describe("POST git/branches", () => {
    it("answers the name and sha of lore/add-a created at the sha", async () => {
      const { call } = lore();
      const res = await call("POST", `${GIT}/branches`, {
        name: "lore/add-a",
        sha: SHA,
      });

      expect({ ...res, asked }).toEqual({
        status: 200,
        body: { name: "lore/add-a", sha: SHA },
        asked: [`createBranchAt:acme/app:lore/add-a:${SHA}`],
      });
    });

    it("answers 409 when the branch already exists", async () => {
      facade.failWith = CONFLICT();
      const { call } = lore();
      const res = await call("POST", `${GIT}/branches`, {
        name: "lore/add-a",
        sha: SHA,
      });

      expect({ status: res.status, asked }).toEqual({
        status: 409,
        asked: [`createBranchAt:acme/app:lore/add-a:${SHA}`],
      });
    });

    it("answers 400 and creates nothing for an empty name", async () => {
      const { call } = lore();
      const res = await call("POST", `${GIT}/branches`, {
        name: "",
        sha: SHA,
      });

      expect({ status: res.status, asked }).toEqual({ status: 400, asked: [] });
    });
  });

  describe("PUT git/branch", () => {
    it("answers the name and sha of lore/add-a reset to the sha expecting the old head", async () => {
      const { call } = lore();
      const res = await call("PUT", `${GIT}/branch`, {
        name: "lore/add-a",
        sha: SHA,
        expectedSha: "abc123",
      });

      expect({ ...res, asked }).toEqual({
        status: 200,
        body: { name: "lore/add-a", sha: SHA },
        asked: [`resetBranch:acme/app:lore/add-a:${SHA}:abc123`],
      });
    });

    it("answers 403 and resets nothing for the default branch main", async () => {
      const { call } = lore();
      const res = await call("PUT", `${GIT}/branch`, {
        name: "main",
        sha: SHA,
      });

      expect({ status: res.status, message: res.body.error, asked }).toEqual({
        status: 403,
        message: "the default branch cannot be reset",
        asked: [],
      });
    });

    it("answers 409 and resets nothing when the head moved from the expected sha", async () => {
      facade.failWith = CONFLICT();
      const { call } = lore();
      const res = await call("PUT", `${GIT}/branch`, {
        name: "lore/add-a",
        sha: SHA,
        expectedSha: "abc123",
      });

      expect({ status: res.status, asked }).toEqual({
        status: 409,
        asked: [`resetBranch:acme/app:lore/add-a:${SHA}:abc123`],
      });
    });
  });

  describe("PUT git/branch with a backup tag", () => {
    it("answers the name and sha of lore/add-a and hands the backup tag and the expected sha on", async () => {
      const { call } = lore();
      const res = await call("PUT", `${GIT}/branch`, {
        name: "lore/add-a",
        sha: SHA,
        expectedSha: "abc123",
        backupTag: "backup/add-a",
      });

      expect({ ...res, asked }).toEqual({
        status: 200,
        body: { name: "lore/add-a", sha: SHA },
        asked: [`resetBranch:acme/app:lore/add-a:${SHA}:abc123:backup/add-a`],
      });
    });

    it("answers 400 and resets nothing for a backup tag without an expected sha", async () => {
      const { call } = lore();
      const res = await call("PUT", `${GIT}/branch`, {
        name: "lore/add-a",
        sha: SHA,
        backupTag: "backup/add-a",
      });

      expect({ status: res.status, asked }).toEqual({ status: 400, asked: [] });
    });

    it("answers 409 when the branch moved or the tag exists", async () => {
      facade.failWith = CONFLICT();
      const { call } = lore();
      const res = await call("PUT", `${GIT}/branch`, {
        name: "lore/add-a",
        sha: SHA,
        expectedSha: "abc123",
        backupTag: "backup/add-a",
      });

      expect(res.status).toBe(409);
    });

    it("answers 403 and tags nothing for the default branch main", async () => {
      const { call } = lore();
      const res = await call("PUT", `${GIT}/branch`, {
        name: "main",
        sha: SHA,
        expectedSha: "abc123",
        backupTag: "backup/main",
      });

      expect({ status: res.status, asked }).toEqual({ status: 403, asked: [] });
    });
  });

  describe("POST git/commits", () => {
    it("answers the commit sha and passes text, base64, link, submodule and deletion changes unchanged", async () => {
      const { call } = lore();
      const draft = {
        message: "Add a",
        changes: ALL_KINDS,
        expectedHeadSha: "abc123",
      };
      const res = await call("POST", `${GIT}/commits`, {
        branch: "lore/add-a",
        ...draft,
      });

      expect({ ...res, asked }).toEqual({
        status: 200,
        body: { sha: "c0ffee" },
        asked: [`commitChanges:acme/app:lore/add-a:${JSON.stringify(draft)}`],
      });
    });

    it("answers 403 and commits nothing to the default branch main", async () => {
      const { call } = lore();
      const res = await call("POST", `${GIT}/commits`, {
        branch: "main",
        message: "Add a",
        changes: ALL_KINDS,
      });

      expect({ status: res.status, message: res.body.error, asked }).toEqual({
        status: 403,
        message: "the default branch takes no commit",
        asked: [],
      });
    });

    it("answers 409 when the branch moved before the commit landed", async () => {
      facade.failWith = CONFLICT();
      const { call } = lore();
      const res = await call("POST", `${GIT}/commits`, {
        branch: "lore/add-a",
        message: "Add a",
        changes: [ALL_KINDS[0]],
        expectedHeadSha: "abc123",
      });

      expect(res.status).toEqual(409);
    });

    const BAD_CHANGES: [string, object[]][] = [
      ["an empty changes list", []],
      [
        "a change with the unknown mode 040000",
        [{ path: "a", mode: "040000", text: "x" }],
      ],
      ["a 160000 change without sha", [{ path: "vendor/lib", mode: "160000" }]],
      [
        "a change carrying both text and base64",
        [{ path: "a", mode: "100644", text: "x", base64: "eA==" }],
      ],
      ["an empty path", [{ path: "", mode: "100644", text: "x" }]],
    ];

    it.each(BAD_CHANGES)(
      "answers 400 and commits nothing for %s",
      async (_title, changes) => {
        const { call } = lore();
        const res = await call("POST", `${GIT}/commits`, {
          branch: "lore/add-a",
          message: "Add a",
          changes,
        });

        expect({ status: res.status, asked }).toEqual({
          status: 400,
          asked: [],
        });
      },
    );
  });

  describe("POST git/pulls", () => {
    it("answers pull 31 in the shape of a pull read after opening lore/add-a as a draft", async () => {
      const { call } = lore();
      const opened = {
        title: "Add a",
        body: "Adds a",
        base: "develop",
        draft: true,
        labels: ["ready"],
      };
      const res = await call("POST", `${GIT}/pulls`, {
        branch: "lore/add-a",
        ...opened,
      });

      expect({ ...res, asked }).toEqual({
        status: 200,
        body: PULL_VIEW,
        asked: [`open:acme/app:lore/add-a:${JSON.stringify(opened)}`],
      });
    });
  });

  describe("PATCH git/pulls/{number}", () => {
    it("answers the pull view after editing the title and closing pull 31", async () => {
      const { call } = lore();
      const edit = { title: "Add b", state: "closed" };
      const res = await call("PATCH", `${GIT}/pulls/31`, edit);

      expect({ ...res, asked }).toEqual({
        status: 200,
        body: PULL_VIEW,
        asked: [`update:acme/app:31:${JSON.stringify(edit)}`],
      });
    });

    it("answers 400 and edits nothing for an empty body", async () => {
      const { call } = lore();
      const res = await call("PATCH", `${GIT}/pulls/31`, {});

      expect({ status: res.status, asked }).toEqual({ status: 400, asked: [] });
    });

    it("answers 400 and edits nothing for the state merged", async () => {
      const { call } = lore();
      const res = await call("PATCH", `${GIT}/pulls/31`, { state: "merged" });

      expect({ status: res.status, asked }).toEqual({ status: 400, asked: [] });
    });
  });

  interface WriteCase {
    route: string;
    method: Method;
    url: string;
    payload: object;
    target: string;
  }
  const WRITES: WriteCase[] = [
    {
      route: "POST /api/repos/{owner}/{repo}/git/branches",
      method: "POST",
      url: `${GIT}/branches`,
      payload: { name: "lore/add-a", sha: SHA },
      target: "branch lore/add-a",
    },
    {
      route: "PUT /api/repos/{owner}/{repo}/git/branch",
      method: "PUT",
      url: `${GIT}/branch`,
      payload: { name: "lore/add-a", sha: SHA },
      target: "branch lore/add-a",
    },
    {
      route: "POST /api/repos/{owner}/{repo}/git/commits",
      method: "POST",
      url: `${GIT}/commits`,
      payload: {
        branch: "lore/add-a",
        message: "Add a",
        changes: [ALL_KINDS[0]],
      },
      target: "branch lore/add-a",
    },
    {
      route: "POST /api/repos/{owner}/{repo}/git/pulls",
      method: "POST",
      url: `${GIT}/pulls`,
      payload: { branch: "lore/add-a", title: "Add a", body: "Adds a" },
      target: "pull 31",
    },
    {
      route: "PATCH /api/repos/{owner}/{repo}/git/pulls/{number}",
      method: "PATCH",
      url: `${GIT}/pulls/31`,
      payload: { title: "Add b" },
      target: "pull 31",
    },
  ];

  describe("audit of a minted token's writes", () => {
    it.each(WRITES)(
      "writes one github_write entry for acme-stations on $route",
      async ({ route, method, url, payload, target }) => {
        const { call, audit } = lore();

        await call(method, url, payload, MINTED);

        expect(audit.entries).toEqual([
          {
            event_type: "github_write",
            repo: "acme/app",
            actor: "token:acme-stations",
            payload: { route, target },
          },
        ]);
      },
    );

    it.each(WRITES)(
      "writes no entry when the port conflicts on $route",
      async ({ method, url, payload }) => {
        facade.failWith = CONFLICT();
        const { call, audit } = lore();

        await call(method, url, payload, MINTED);

        expect(audit.entries).toEqual([]);
      },
    );

    it.each(WRITES)(
      "writes no entry for a person write on $route",
      async ({ method, url, payload }) => {
        const { call, audit } = lore();

        await call(method, url, payload);

        expect(audit.entries).toEqual([]);
      },
    );

    it("writes no entry for a refused reset of the default branch", async () => {
      const { call, audit } = lore();

      await call("PUT", `${GIT}/branch`, { name: "main", sha: SHA }, MINTED);

      expect(audit.entries).toEqual([]);
    });

    it("writes no entry for a refused commit to the default branch", async () => {
      const { call, audit } = lore();

      await call(
        "POST",
        `${GIT}/commits`,
        { branch: "main", message: "Add a", changes: [ALL_KINDS[0]] },
        MINTED,
      );

      expect(audit.entries).toEqual([]);
    });
  });

  describe("scope and guard", () => {
    it.each(WRITES)(
      "answers 403 and writes nothing for a read token on $route",
      async ({ method, url, payload }) => {
        const { call, audit } = lore();
        const res = await call(method, url, payload, READER);

        expect({ status: res.status, asked, audit: audit.entries }).toEqual({
          status: 403,
          asked: [],
          audit: [],
        });
      },
    );

    it("declares every route with the station-service guard at the write level", () => {
      const declared = lore()
        .server.table()
        .map((route) => ({
          route: `${route.method.toUpperCase()} ${route.path}`,
          declaration: repoDeclarationOf({ route }),
        }))
        .sort((a, b) => a.route.localeCompare(b.route));

      expect(declared).toEqual(
        WRITES.map(({ route }) => ({
          route,
          declaration: {
            level: "write",
            source: { from: "path" },
            mintedOnboarded: true,
          },
        })).sort((a, b) => a.route.localeCompare(b.route)),
      );
    });
  });
});
