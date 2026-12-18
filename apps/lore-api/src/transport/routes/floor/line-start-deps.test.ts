import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { IssueRef } from "@re-cinq/lore-shared/project/lib/github-port.js";
import type { Octokit } from "octokit";
import type { Pool } from "pg";
import { getIssueStrict } from "@re-cinq/lore-shared/project/lib/platform-github-read-strict.js";
import { FloorLines } from "../../../work/pack/repo-lines-floor.fixtures.js";
import { handleLineStart } from "./line-start.js";
import {
  allowedRepos,
  issueStarterOn,
  lineOwnersOf,
  lineStartTokensReader,
  liveLineStartDeps,
  shippedLinesReader,
  starterFrom,
} from "./line-start-deps.js";

const ISSUE: IssueRef = {
  repo: "acme/app",
  number: 3,
  title: "Intake",
  state: "open",
  labels: [],
  authorId: 4242,
};

const PIPELINE = (id: string) => ({
  name: `${id}.yaml`,
  text: `line:\n  id: ${id}\n  stations: []\n`,
});

describe("allowedRepos", () => {
  it("splits LORE_LINE_START_REPOS on commas, trims and lowercases each entry and drops empty ones", () => {
    expect(allowedRepos(" Acme/App , ,acme/Other,")).toEqual([
      "acme/app",
      "acme/other",
    ]);
  });

  it("allows no repository when LORE_LINE_START_REPOS is unset", () => {
    expect(allowedRepos(undefined)).toEqual([]);
  });
});

describe("lineStartTokensReader", () => {
  const LONG = "a".repeat(32);
  const NEXT = "b".repeat(40);

  it("keeps every configured token of at least 32 characters, and logs nothing", () => {
    const logged: string[] = [];
    const read = lineStartTokensReader((line) => logged.push(line));

    expect({ tokens: read(` ${LONG} , ${NEXT}\n`), logged }).toEqual({
      tokens: [LONG, NEXT],
      logged: [],
    });
  });

  it("ignores a token shorter than 32 characters, and logs that once at error level without the token", () => {
    const logged: string[] = [];
    const read = lineStartTokensReader((line) => logged.push(line));
    const short = "s".repeat(31);

    const first = read(`${short},${LONG}`);
    const second = read(`${short},${LONG}`);

    expect({ first, second, logged }).toEqual({
      first: [LONG],
      second: [LONG],
      logged: [
        "[line-start] ignoring 1 of the 2 tokens in LORE_LINE_START_TOKEN: each must be at least 32 characters",
      ],
    });
    expect(logged.join("")).not.toContain(short);
  });

  it("keeps no token when every configured one is too short, so every start is refused", async () => {
    const logged: string[] = [];
    const tokens = lineStartTokensReader((line) => logged.push(line))(
      "line-start-token",
    );
    const answer = await handleLineStart(
      {
        tokens,
        repos: ["acme/app"],
        lineOwners: async () => ({
          listed: [],
          otherScopes: [],
          ownVersions: [],
        }),
        shippedLines: async () => new Set<string>(),
        packLines: async () => new Set<string>(),
        floorConfigured: true,
        isOnboarded: async () => true,
        repoRecord: async () => null,
        starterOf: async () => ({ open: true, githubId: 4242 }),
        permissionOf: async () => "write",
        isLoreApp: async () => false,
        commentOf: async () => null,
        commentDays: 14,
        now: () => new Date("2026-12-18T12:00:00Z"),
        notice: async () => {},
        start: () => Promise.reject(new Error("nothing may start")),
        runStart: async () => null,
        audit: async () => undefined,
      },
      "line-start-token",
      "request-intake",
      {},
    );

    expect({ tokens, status: answer.code, logged }).toEqual({
      tokens: [],
      status: 401,
      logged: [
        "[line-start] ignoring 1 of the 1 tokens in LORE_LINE_START_TOKEN: each must be at least 32 characters; every start is refused",
      ],
    });
  });
});

describe("starterFrom", () => {
  it("reads an open issue as open, with its author's GitHub id", () => {
    expect(starterFrom(ISSUE)).toEqual({ open: true, githubId: 4242 });
  });

  it("reads a closed issue as not open", () => {
    expect(starterFrom({ ...ISSUE, state: "closed" }).open).toBe(false);
  });

  it("reads an issue GitHub names no author of as having no GitHub id", () => {
    expect(starterFrom({ ...ISSUE, authorId: undefined }).githubId).toBeNull();
  });
});

describe("shippedLinesReader", () => {
  it("reads the line ids of the shipped pipeline files once and keeps them", async () => {
    let reads = 0;
    const shipped = shippedLinesReader(
      async () => {
        reads += 1;

        return [PIPELINE("code-review"), PIPELINE("onboard")];
      },
      (text) => ({ line: { id: /id: (\S+)/.exec(text)?.[1] ?? "" } }),
    );

    await shipped();

    expect({ lines: [...(await shipped())], reads }).toEqual({
      lines: ["code-review", "onboard"],
      reads: 1,
    });
  });

  it("fails the ask, and reads again on the next one, when the shipped pipeline files cannot be read", async () => {
    let reads = 0;
    const shipped = shippedLinesReader(
      async () => {
        reads += 1;
        enforceTrue(reads > 1, Error, "floor-pipelines is missing");

        return [PIPELINE("code-review")];
      },
      (text) => ({ line: { id: /id: (\S+)/.exec(text)?.[1] ?? "" } }),
    );

    await expect(shipped()).rejects.toThrow("floor-pipelines is missing");
    expect([...(await shipped())]).toEqual(["code-review"]);
  });

  it("reads each line id from the file's YAML alone, with no environment to fill its placeholders", async () => {
    const shipped = shippedLinesReader(async () => [
      {
        name: "code-review.yaml",
        text: "line:\n  id: code-review\n  stations: []\nstations:\n  - id: post-review\n    url: ${LORE_UNSET_PLACEHOLDER_FOR_TEST}\n",
      },
      PIPELINE("onboard"),
    ]);

    expect([...(await shipped())]).toEqual(["code-review", "onboard"]);
  });

  it("fails the ask rather than answer an empty set when no shipped pipeline file names a line", async () => {
    const shipped = shippedLinesReader(
      async () => [],
      () => ({}),
    );

    await expect(shipped()).rejects.toThrow("no shipped pipeline file");
  });
});

function githubAnswering(answer: number | Record<string, unknown>) {
  const asked: string[] = [];
  const issues = {
    get: async (params: {
      owner: string;
      repo: string;
      issue_number: number;
    }) => {
      asked.push(`${params.owner}/${params.repo}#${params.issue_number}`);

      if (typeof answer === "number") {
        throw Object.assign(new Error(`GitHub answered ${answer}`), {
          status: answer,
        });
      }

      return { data: answer };
    },
  };
  const ok = { rest: { issues } } as unknown as Octokit;

  return {
    asked,
    github: {
      getIssueStrict: (repo: string, issue: number) =>
        getIssueStrict(ok, repo, issue),
    },
  };
}

const OPEN_ISSUE = {
  number: 3,
  title: "Intake",
  state: "open",
  labels: [],
  html_url: "https://github.com/acme/app/issues/3",
  user: { id: 4242 },
};

describe("issueStarterOn, the issue read of a line start", () => {
  it("reads the issue through GitHub's strict read, as open and with its author", async () => {
    const { github, asked } = githubAnswering(OPEN_ISSUE);

    expect({
      starter: await issueStarterOn(github)("acme/app", 3),
      asked,
    }).toEqual({
      starter: { open: true, githubId: 4242 },
      asked: ["acme/app#3"],
    });
  });

  it("answers a 404 or 410 as no issue, and throws every other failure on", async () => {
    const read = (status: number) =>
      issueStarterOn(githubAnswering(status).github)("acme/app", 3).then(
        (starter) => starter,
        (error: unknown) => (error as Error).message,
      );

    expect(
      await Promise.all([404, 410, 401, 403, 429, 500, 503].map(read)),
    ).toEqual([
      null,
      null,
      "GitHub answered 401",
      "GitHub answered 403",
      "GitHub answered 429",
      "GitHub answered 500",
      "GitHub answered 503",
    ]);
  });
});

describe("handleLineStart over issueStarterOn", () => {
  beforeEach(() => {
    vi.stubEnv("GITHUB_HOST", "github.com");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const decide = (status: number) =>
    handleLineStart(
      {
        tokens: ["t".repeat(32)],
        repos: ["acme/app"],
        lineOwners: async () => ({
          listed: [],
          otherScopes: [],
          ownVersions: [],
        }),
        shippedLines: async () => new Set(["implementation-loop"]),
        packLines: async () => new Set<string>(),
        floorConfigured: true,
        isOnboarded: async () => true,
        repoRecord: async () => ({ githubId: 77, settings: {} }),
        starterOf: issueStarterOn(githubAnswering(status).github),
        permissionOf: async () => "write",
        isLoreApp: async () => false,
        commentOf: async () => null,
        commentDays: 14,
        now: () => new Date("2026-12-18T12:00:00Z"),
        notice: async () => {},
        start: () => Promise.reject(new Error("nothing may start")),
        runStart: async () => null,
        audit: async () => undefined,
      },
      "t".repeat(32),
      "request-intake",
      {
        repo: "github.com/acme/app",
        startItems: {
          issue_url: {
            kind: "value",
            ref: "https://github.com/acme/app/issues/3",
            by: "poller",
          },
        },
      },
    );

  it("answers 404 issue_not_found to GitHub's 404 or 410, and 503 github_unavailable to a 500, a 503, a rate limit or a refused App", async () => {
    const answers = await Promise.all(
      [404, 410, 500, 503, 429, 403, 401].map(decide),
    );

    expect(
      answers.map(
        ({ code, body }) => `${code} ${"title" in body ? body.title : ""}`,
      ),
    ).toEqual([
      "404 issue_not_found",
      "404 issue_not_found",
      "503 github_unavailable",
      "503 github_unavailable",
      "503 github_unavailable",
      "503 github_unavailable",
      "503 github_unavailable",
    ]);
  });
});

describe("liveLineStartDeps packLines", () => {
  const poolHoldingPackSync = {
    query: async (sql: string, params: unknown[]) => ({
      rows:
        sql.includes("lore.settings") && params[0] === "pack.sync"
          ? [
              {
                value: JSON.stringify({
                  repo: "acme/lore-pack",
                  ref: null,
                  commit: "9a7b72d96c4cbaadf77c7bcdc9f885dfb099c36d",
                  applied_at: "2026-12-18T08:00:00.000Z",
                  agent_count: 0,
                  line_count: 1,
                  extra_count: 0,
                  refused_files: [],
                  agents: [],
                  agent_files: [],
                  pipelines: ["implementation-loop"],
                  skill_count: 0,
                  skills: [],
                  error: null,
                  error_at: null,
                }),
              },
            ]
          : [],
    }),
  } as unknown as Pool;

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("lists implementation-loop, the pipeline pack.sync records, while LORE_PACK_REPO is set", async () => {
    vi.stubEnv("LORE_PACK_REPO", "acme/lore-pack");

    expect(
      await liveLineStartDeps(() => poolHoldingPackSync).packLines(),
    ).toEqual(new Set(["implementation-loop"]));
  });

  it("lists no line while LORE_PACK_REPO is unset, whatever pack.sync records", async () => {
    vi.stubEnv("LORE_PACK_REPO", "");

    expect(
      await liveLineStartDeps(() => poolHoldingPackSync).packLines(),
    ).toEqual(new Set());
  });
});

describe("lineOwnersOf", () => {
  const rowsBySql = (sql: string) =>
    sql.includes("repo_pack_syncs")
      ? [{ lines: ["triage-experiment"] }]
      : [{ full_name: "acme/gadgets" }, { full_name: "Acme/My.Repo" }];

  it("reads the lines acme/app lists and the scopes of the other repositories", async () => {
    const pool = {
      query: async (sql: string) => ({ rows: rowsBySql(sql) }),
    } as unknown as Pool;

    expect(await lineOwnersOf(pool, "acme/app", () => null)).toEqual({
      listed: ["triage-experiment"],
      otherScopes: ["acme-gadgets", "acme-my-d-repo"],
      ownVersions: [],
    });
  });

  it("names triage-experiment among acme/app's own versions when the floor holds acme/app's version of that line", async () => {
    const pool = {
      query: async (sql: string) => ({ rows: rowsBySql(sql) }),
    } as unknown as Pool;
    const floorLines = new FloorLines("assembly_line");
    const body = { entry: "a", exit: "a", args: {}, nodes: [], edges: [] };

    await floorLines.put("triage-experiment", body);
    await floorLines
      .forRepo("github.com/acme/app")
      .put("triage-experiment", body);

    expect(
      (
        await lineOwnersOf(pool, "acme/app", (floorRepo) =>
          floorLines.forRepo(floorRepo),
        )
      ).ownVersions,
    ).toEqual(["triage-experiment"]);
  });

  it("knows no line and no other repository without a database", async () => {
    expect(await lineOwnersOf(null, "acme/app", () => null)).toEqual({
      listed: [],
      otherScopes: [],
      ownVersions: [],
    });
  });
});
