import { describe, it, expect, vi, beforeEach } from "vitest";
import Hapi from "@hapi/hapi";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const asked: string[] = [];
const facade = {
  failWith: null as Error | null,
  file: "export const a = 1;\n" as string | null,
  pulls: [] as object[],
  pull: null as object | null,
};

const CHECKS = {
  checkRuns: [
    {
      id: 5,
      name: "build",
      status: "completed",
      conclusion: "success",
      app: "github-actions",
    },
  ],
  statuses: [
    {
      context: "ci/legacy",
      state: "pending",
      description: "queued",
      targetUrl: "https://ci.example/1",
    },
  ],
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
        repository: () =>
          record(`repository:${repo}`, {
            defaultBranch: "main",
            visibility: "private",
          }),
        readStrict: (path: string, ref: string) =>
          record(`readStrict:${repo}:${path}:${ref}`, facade.file),
        defaultBranch: () => record(`defaultBranch:${repo}`, "main"),
        headSha: (branch: string) =>
          record(`headSha:${repo}:${branch}`, "abc123"),
        compare: (
          base: string,
          head: string,
          options?: { commits?: boolean },
        ) =>
          record(
            `compare:${repo}:${base}:${head}${options?.commits ? ":commits" : ""}`,
            {
              ahead: 2,
              behind: 1,
              files: [{ filename: "src/a.ts", status: "modified" }],
              ...(options?.commits
                ? {
                    commits: [{ sha: "c1", message: "first", author: "ada" }],
                  }
                : {}),
            },
          ),
        commitInfo: (sha: string) =>
          record(`commitInfo:${repo}:${sha}`, {
            sha,
            message: "merge it",
            parents: ["p1", "p2"],
          }),
        commitFiles: (sha: string) =>
          record(`commitFiles:${repo}:${sha}`, [
            { filename: "src/b.ts", status: "added" },
          ]),
      },
      pulls: {
        listBranchCommits: (branch: string, limit: number) =>
          record(`listBranchCommits:${repo}:${branch}:${limit}`, [
            { sha: "s1", message: "first", date: "2026-12-01T10:00:00Z" },
            { sha: "s2", message: "second", date: "2026-12-02T10:00:00Z" },
          ]),
        checksOf: (ref: string) => record(`checksOf:${repo}:${ref}`, CHECKS),
        listByHead: (branch: string) =>
          record(`listByHead:${repo}:${branch}`, facade.pulls),
        get: (number: number) => record(`get:${repo}:${number}`, facade.pull),
      },
    }),
  };
});

import { gitReadRoutes } from "./git-read-routes.js";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { zodFailAction } from "../../http/zod-validate.js";
import { repoDeclarationOf } from "../../http/repo-declaration.js";

const LEGACY = "legacy-service-token";

function lore(login: string | null = "lore-app[bot]") {
  const pool = makePool();
  const server = Hapi.server({
    routes: { validate: { failAction: zodFailAction } },
  });

  process.env.LORE_INGEST_TOKEN = LEGACY;
  pool.query.mockImplementation(async () => ({ rows: [] }));
  registerBearerScope(server, () => pool as never);
  server.route(gitReadRoutes(async () => login ?? undefined));

  return {
    server,
    get: async (url: string) => {
      const res = await server.inject({
        method: "GET",
        url,
        headers: { authorization: `Bearer ${LEGACY}` },
      });

      return { status: res.statusCode, body: JSON.parse(res.payload) };
    },
  };
}

const GIT = "/api/repos/acme/app/git";

const OPEN_PULL = {
  number: 12,
  title: "Add a",
  state: "open",
  branch: "feature/x",
  url: "https://github.com/acme/app/pull/12",
  labels: ["lore"],
};
const FULL_PULL = {
  ...OPEN_PULL,
  number: 11,
  state: "merged",
  author: "octocat",
  draft: true,
  headSha: "abc123",
  baseBranch: "main",
  body: "text",
  createdAt: "2026-12-01T09:00:00Z",
  mergedAt: "2026-12-02T09:00:00Z",
  closedAt: "2026-12-02T09:00:00Z",
};

const VIEW_OF_OPEN_PULL = {
  number: 12,
  title: "Add a",
  state: "open",
  branch: "feature/x",
  baseBranch: null,
  headSha: null,
  draft: false,
  url: "https://github.com/acme/app/pull/12",
  author: null,
  body: null,
  createdAt: null,
  mergedAt: null,
  closedAt: null,
  labels: ["lore"],
};
const VIEW_OF_FULL_PULL = {
  number: 11,
  title: "Add a",
  state: "merged",
  branch: "feature/x",
  baseBranch: "main",
  headSha: "abc123",
  draft: true,
  url: "https://github.com/acme/app/pull/12",
  author: "octocat",
  body: "text",
  createdAt: "2026-12-01T09:00:00Z",
  mergedAt: "2026-12-02T09:00:00Z",
  closedAt: "2026-12-02T09:00:00Z",
  labels: ["lore"],
};

describe("git read routes", () => {
  beforeEach(() => {
    asked.length = 0;
    facade.failWith = null;
    facade.file = "export const a = 1;\n";
    facade.pulls = [];
    facade.pull = null;
  });

  it("answers the default branch main and the visibility private of acme/app", async () => {
    const res = await lore().get(GIT);

    expect({ ...res, asked }).toEqual({
      status: 200,
      body: { defaultBranch: "main", visibility: "private" },
      asked: ["repository:acme/app"],
    });
  });

  it("answers the text of src/a.ts at the ref abc", async () => {
    const res = await lore().get(`${GIT}/file?path=src/a.ts&ref=abc`);

    expect({ ...res, asked }).toEqual({
      status: 200,
      body: { path: "src/a.ts", ref: "abc", text: "export const a = 1;\n" },
      asked: ["readStrict:acme/app:src/a.ts:abc"],
    });
  });

  it("reads src/a.ts at the default branch main and answers main as the ref when no ref is given", async () => {
    const res = await lore().get(`${GIT}/file?path=src/a.ts`);

    expect({ ...res, asked }).toEqual({
      status: 200,
      body: { path: "src/a.ts", ref: "main", text: "export const a = 1;\n" },
      asked: ["defaultBranch:acme/app", "readStrict:acme/app:src/a.ts:main"],
    });
  });

  it("answers 400 and reads nothing for a file without a path", async () => {
    const res = await lore().get(`${GIT}/file?ref=abc`);

    expect({ status: res.status, asked }).toEqual({ status: 400, asked: [] });
  });

  it("answers 404 for a path that is no file at the ref", async () => {
    facade.file = null;
    const res = await lore().get(`${GIT}/file?path=src/gone.ts&ref=abc`);

    expect(res.status).toBe(404);
  });

  it("answers the sha abc123 of the branch feature/x", async () => {
    const res = await lore().get(`${GIT}/branch?name=feature/x`);

    expect({ ...res, asked }).toEqual({
      status: 200,
      body: { name: "feature/x", sha: "abc123" },
      asked: ["headSha:acme/app:feature/x"],
    });
  });

  it("answers 404 for a branch GitHub does not have", async () => {
    facade.failWith = Object.assign(new Error("Not Found"), { status: 404 });
    const res = await lore().get(`${GIT}/branch?name=gone`);

    expect({ status: res.status, asked }).toEqual({
      status: 404,
      asked: ["headSha:acme/app:gone"],
    });
  });

  it("answers 400 for a branch without a name", async () => {
    const res = await lore().get(`${GIT}/branch`);

    expect({ status: res.status, asked }).toEqual({ status: 400, asked: [] });
  });

  it("answers 2 ahead, 1 behind and the changed files of feature/x against main", async () => {
    const res = await lore().get(`${GIT}/compare?base=main&head=feature/x`);

    expect({ ...res, asked }).toEqual({
      status: 200,
      body: {
        ahead: 2,
        behind: 1,
        files: [{ filename: "src/a.ts", status: "modified" }],
      },
      asked: ["compare:acme/app:main:feature/x"],
    });
  });

  it("answers the commits of the comparison too when commits=true is asked", async () => {
    const res = await lore().get(
      `${GIT}/compare?base=main&head=feature/x&commits=true`,
    );

    expect({ ...res, asked }).toEqual({
      status: 200,
      body: {
        ahead: 2,
        behind: 1,
        files: [{ filename: "src/a.ts", status: "modified" }],
        commits: [{ sha: "c1", message: "first", author: "ada" }],
      },
      asked: ["compare:acme/app:main:feature/x:commits"],
    });
  });

  it("answers a comparison without a commits key when commits is not asked", async () => {
    const res = await lore().get(`${GIT}/compare?base=main&head=feature/x`);

    expect(Object.keys(res.body).sort()).toEqual(["ahead", "behind", "files"]);
  });

  it("answers 400 for commits=false", async () => {
    const res = await lore().get(
      `${GIT}/compare?base=main&head=feature/x&commits=false`,
    );

    expect({ status: res.status, asked }).toEqual({ status: 400, asked: [] });
  });

  it("answers the sha, message and parents p1 and p2 of commit s1", async () => {
    const res = await lore().get(`${GIT}/commits/s1`);

    expect({ ...res, asked }).toEqual({
      status: 200,
      body: { sha: "s1", message: "merge it", parents: ["p1", "p2"] },
      asked: ["commitInfo:acme/app:s1"],
    });
  });

  it("answers 404 for a commit GitHub does not have", async () => {
    facade.failWith = Object.assign(new Error("Not Found"), { status: 404 });
    const res = await lore().get(`${GIT}/commits/gone`);

    expect(res.status).toBe(404);
  });

  it.each(["?base=main", "?head=feature/x"])(
    "answers 400 for a compare with only %s",
    async (query) => {
      const res = await lore().get(`${GIT}/compare${query}`);

      expect({ status: res.status, asked }).toEqual({ status: 400, asked: [] });
    },
  );

  it("answers the 5 newest commits of feature/x newest first", async () => {
    const res = await lore().get(`${GIT}/commits?ref=feature/x&limit=5`);

    expect({ ...res, asked }).toEqual({
      status: 200,
      body: {
        commits: [
          { sha: "s2", message: "second", date: "2026-12-02T10:00:00Z" },
          { sha: "s1", message: "first", date: "2026-12-01T10:00:00Z" },
        ],
      },
      asked: ["listBranchCommits:acme/app:feature/x:5"],
    });
  });

  it("reads 20 commits of the default branch main when no ref and no limit are given", async () => {
    const res = await lore().get(`${GIT}/commits`);

    expect({ status: res.status, asked }).toEqual({
      status: 200,
      asked: ["defaultBranch:acme/app", "listBranchCommits:acme/app:main:20"],
    });
  });

  it("answers 400 and reads nothing for a limit of 101 commits", async () => {
    const res = await lore().get(`${GIT}/commits?limit=101`);

    expect({ status: res.status, asked }).toEqual({ status: 400, asked: [] });
  });

  it("answers the files commit s1 changed", async () => {
    const res = await lore().get(`${GIT}/commits/s1/files`);

    expect({ ...res, asked }).toEqual({
      status: 200,
      body: { files: [{ filename: "src/b.ts", status: "added" }] },
      asked: ["commitFiles:acme/app:s1"],
    });
  });

  it("answers the check runs and statuses of the ref abc123 as the facade has them", async () => {
    const res = await lore().get(`${GIT}/checks?ref=abc123`);

    expect({ ...res, asked }).toEqual({
      status: 200,
      body: CHECKS,
      asked: ["checksOf:acme/app:abc123"],
    });
  });

  it("answers 400 for checks without a ref", async () => {
    const res = await lore().get(`${GIT}/checks`);

    expect({ status: res.status, asked }).toEqual({ status: 400, asked: [] });
  });

  it("answers every pull of feature/x in the facade's newest-first order, absent fields as null and draft as false", async () => {
    facade.pulls = [OPEN_PULL, FULL_PULL];
    const res = await lore().get(`${GIT}/pulls?head=feature/x`);

    expect({ ...res, asked }).toEqual({
      status: 200,
      body: { pulls: [VIEW_OF_OPEN_PULL, VIEW_OF_FULL_PULL] },
      asked: ["listByHead:acme/app:feature/x"],
    });
  });

  it("answers only the open pull for state=open", async () => {
    facade.pulls = [OPEN_PULL, FULL_PULL];
    const res = await lore().get(`${GIT}/pulls?head=feature/x&state=open`);

    expect(res.body).toEqual({ pulls: [VIEW_OF_OPEN_PULL] });
  });

  it("answers the merged and closed pulls for state=closed, the most recently closed first", async () => {
    const closedLater = {
      ...OPEN_PULL,
      number: 9,
      state: "closed",
      closedAt: "2026-12-05T09:00:00Z",
    };
    const closedEarlier = { ...FULL_PULL, number: 8 };

    facade.pulls = [OPEN_PULL, closedEarlier, closedLater];
    const res = await lore().get(`${GIT}/pulls?head=feature/x&state=closed`);

    expect(
      res.body.pulls.map((pull: { number: number }) => pull.number),
    ).toEqual([9, 8]);
  });

  it("answers 400 for pulls without a head", async () => {
    const res = await lore().get(`${GIT}/pulls`);

    expect({ status: res.status, asked }).toEqual({ status: 400, asked: [] });
  });

  it("answers pull 11 as a view", async () => {
    facade.pull = FULL_PULL;
    const res = await lore().get(`${GIT}/pulls/11`);

    expect({ ...res, asked }).toEqual({
      status: 200,
      body: VIEW_OF_FULL_PULL,
      asked: ["get:acme/app:11"],
    });
  });

  it("answers 404 for a pull the facade does not have", async () => {
    const res = await lore().get(`${GIT}/pulls/99`);

    expect(res.status).toBe(404);
  });

  it("answers the App login the injected reader gives", async () => {
    const res = await lore().get(`${GIT}/login`);

    expect(res).toEqual({ status: 200, body: { login: "lore-app[bot]" } });
  });

  it("answers a null login when the reader has none", async () => {
    const res = await lore(null).get(`${GIT}/login`);

    expect(res).toEqual({ status: 200, body: { login: null } });
  });

  it("declares every route with the station-service guard at the read level", () => {
    const declared = lore()
      .server.table()
      .map((route) => ({
        route: `${route.method.toUpperCase()} ${route.path}`,
        declaration: repoDeclarationOf({ route }),
      }))
      .sort((a, b) => a.route.localeCompare(b.route));

    expect(declared).toEqual(
      [
        "",
        "/file",
        "/branch",
        "/compare",
        "/commits",
        "/commits/{sha}",
        "/commits/{sha}/files",
        "/checks",
        "/pulls",
        "/pulls/{number}",
        "/login",
      ]
        .map((suffix) => ({
          route: `GET /api/repos/{owner}/{repo}/git${suffix}`,
          declaration: {
            level: "read",
            source: { from: "path" },
            mintedOnboarded: true,
          },
        }))
        .sort((a, b) => a.route.localeCompare(b.route)),
    );
  });
});
