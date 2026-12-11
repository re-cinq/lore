import { generateKeyPairSync } from "node:crypto";
import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACME_REVIEW_TEXT } from "./pack-fakes.fixtures.js";
import {
  repoPackSyncDeps,
  syncProductionRepoPack,
} from "./production-pack-deps.js";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ENV = {
  GITHUB_APP_ID: "12345",
  GITHUB_APP_PRIVATE_KEY: privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString(),
  GITHUB_APP_INSTALLATION_ID: "99999999",
  FLOOR_API_URL: "http://floor.test",
  FLOOR_SERVICE_TOKEN: "floor-token",
};
const BUILD = "35c9e97";
const MODEL_ONLY = "---\nmodel: claude-opus-5-5\n---\n";
const FLOOR_SETTINGS = {
  prompt: "Review the diff.",
  image: "agent:1",
  timeoutMinutes: 15,
};

interface Query {
  text: string;
  params: unknown[];
}

interface World {
  refs: Record<string, string>;
  defaultBranches: Record<string, string>;
  trees: Record<string, Record<string, string>>;
  unavailable: string[];
  floor: Record<string, unknown>;
  requested: string[];
  floorPuts: { path: string; body: unknown }[];
}

let world: World;

describe("repoPackSyncDeps", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("answers 35c9e97:4f1c2aa for build 35c9e97 and pack head 4f1c2aa of acme/lore-pack at release, not main head 9d8e7f6", async () => {
    stubWorld({
      refs: {
        "acme/lore-pack@release": "4f1c2aa",
        "acme/lore-pack@main": "9d8e7f6",
      },
    });

    const version = await repoPackSyncDeps(recordingPool().pool, {
      ...ENV,
      LORE_BUILD_SHA: BUILD,
      LORE_PACK_REPO: "acme/lore-pack",
      LORE_PACK_REF: "release",
    }).belowVersion();

    expect(version).toEqual("35c9e97:4f1c2aa");
  });

  it("answers 35c9e97:none and asks GitHub nothing when LORE_PACK_REPO is unset", async () => {
    stubWorld({});

    const version = await repoPackSyncDeps(recordingPool().pool, {
      ...ENV,
      LORE_BUILD_SHA: BUILD,
    }).belowVersion();

    expect({ version, requested: world.requested }).toEqual({
      version: "35c9e97:none",
      requested: [],
    });
  });

  it("answers dev:none without LORE_BUILD_SHA and LORE_PACK_REPO", async () => {
    stubWorld({});

    const version = await repoPackSyncDeps(recordingPool().pool, {
      ...ENV,
    }).belowVersion();

    expect(version).toEqual("dev:none");
  });

  it("answers the head of trunk, the default branch of acme/widgets, for an undefined ref", async () => {
    stubWorld({
      defaultBranches: { "acme/widgets": "trunk" },
      refs: { "acme/widgets@trunk": "beef123", "acme/widgets@main": "wrong00" },
    });

    const commit = await repoPackSyncDeps(
      recordingPool().pool,
      ENV,
    ).reader.headCommit("acme/widgets", undefined);

    expect(commit).toEqual("beef123");
  });

  it("puts the reviewer body to the floor with the variant under github.com/acme/widgets and the org settings unchanged", async () => {
    stubWorld({
      floor: { reviewer: { settings: FLOOR_SETTINGS } },
    });

    await repoPackSyncDeps(recordingPool().pool, ENV).floor.replaceVariant(
      "acme/widgets",
      "reviewer",
      { model: "claude-opus-5-5" },
    );

    expect(world.floorPuts).toEqual([
      {
        path: "/agent-definitions/reviewer",
        body: {
          settings: FLOOR_SETTINGS,
          variants: {
            "github.com/acme/widgets": { model: "claude-opus-5-5" },
          },
        },
      },
    ]);
  });

  it("writes the sync of acme/widgets to lore.repo_pack_syncs keyed on the repo and reads it back by that key", async () => {
    stubWorld({});
    const { pool, queries } = recordingPool();
    const { syncs } = repoPackSyncDeps(pool, ENV);

    await syncs.write({
      repo: "acme/widgets",
      commit: "beef123",
      belowVersion: "35c9e97:none",
      appliedAt: new Date("2026-12-09T10:00:00.000Z"),
      agents: [
        {
          name: "reviewer",
          source: "override",
          path: ".lore/agents/reviewer.md",
        },
      ],
      skills: [],
      lines: [],
      refusedFiles: [],
      error: null,
      errorAt: null,
    });
    await syncs.read("acme/widgets");

    expect(
      queries.map(({ text, params }) => ({
        table: /lore\.repo_pack_syncs/.exec(text)?.[0],
        verb: text.trim().split(/\s/)[0],
        key: params[0],
      })),
    ).toEqual([
      { table: "lore.repo_pack_syncs", verb: "INSERT", key: "acme/widgets" },
      { table: "lore.repo_pack_syncs", verb: "SELECT", key: "acme/widgets" },
    ]);
  });

  it("answers applied with variant/code-review for a model-only .lore/agents/code-review.md at the default branch head, holding the lease repo-pack-sync:acme/widgets while it ran", async () => {
    stubWorld({
      defaultBranches: { "acme/widgets": "trunk" },
      refs: { "acme/widgets@trunk": "beef123" },
      trees: {
        "acme/widgets@beef123": { ".lore/agents/code-review.md": MODEL_ONLY },
      },
      floor: { "code-review": { settings: FLOOR_SETTINGS } },
    });
    const { pool, queries } = recordingPool();

    const result = await syncProductionRepoPack(pool, "acme/widgets", {
      ...ENV,
      LORE_BUILD_SHA: BUILD,
    });

    expect({
      result,
      variants: world.floorPuts.map(({ body }) => body),
      lease: queries
        .filter(({ text }) => text.includes("pipeline.task_leases"))
        .map(({ text, params }) => ({
          verb: text.trim().split(/\s/)[0],
          key: params[0],
        })),
    }).toEqual({
      result: {
        status: "applied",
        commit: "beef123",
        changed: ["variant/code-review"],
        refused: [],
      },
      variants: [
        {
          settings: FLOOR_SETTINGS,
          variants: {
            "github.com/acme/widgets": { model: "claude-opus-5-5" },
          },
        },
      ],
      lease: [
        { verb: "WITH", key: "repo-pack-sync:acme/widgets" },
        { verb: "DELETE", key: "repo-pack-sync:acme/widgets" },
      ],
    });
  });

  it("inserts acme-review into lore.skill_definitions for acme/widgets by the repository's name when .lore/skills/acme-review.md is at its default branch head", async () => {
    stubWorld({
      refs: { "acme/widgets@main": "beef123" },
      trees: {
        "acme/widgets@beef123": {
          ".lore/skills/acme-review.md": ACME_REVIEW_TEXT,
        },
      },
    });
    const { pool, queries } = recordingPool();

    const result = await syncProductionRepoPack(pool, "acme/widgets", {
      ...ENV,
      LORE_BUILD_SHA: BUILD,
    });

    expect({
      changed:
        "status" in result && result.status === "applied" && result.changed,
      inserts: queries
        .filter(({ text }) =>
          text.startsWith("INSERT INTO lore.skill_definitions"),
        )
        .map(({ params }) => [params[0], params[5]]),
    }).toEqual({
      changed: ["skill/acme-review"],
      inserts: [["acme-review", "acme/widgets"]],
    });
  });

  it("answers failed with the upstream error, puts nothing to the floor and records the error when GitHub answers 502 for the head of acme/widgets", async () => {
    stubWorld({
      unavailable: ["/repos/acme/widgets/git/ref/heads/main"],
    });
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { pool, queries } = recordingPool();
    let settled = false;

    const pending = syncProductionRepoPack(pool, "acme/widgets", ENV).finally(
      () => {
        settled = true;
      },
    );

    while (!settled) {
      await vi.advanceTimersByTimeAsync(1_000);
    }
    const result = await pending;

    expect({
      result,
      floorPuts: world.floorPuts,
      recorded: queries
        .filter(({ text }) =>
          text.startsWith("INSERT INTO lore.repo_pack_syncs"),
        )
        .map(({ params }) => params),
      lease: queries
        .filter(({ text }) => text.includes("pipeline.task_leases"))
        .map(({ text }) => text.trim().split(/\s/)[0]),
    }).toEqual({
      result: { status: "failed", error: "upstream failure" },
      floorPuts: [],
      recorded: [
        [
          "acme/widgets",
          null,
          null,
          null,
          "[]",
          "[]",
          "[]",
          "[]",
          "upstream failure",
          expect.any(Date),
        ],
      ],
      lease: ["WITH", "DELETE"],
    });
  });

  it("rejects with cannot read .lore/agents/reviewer.md at beef123 when GitHub answers 404 for the file", async () => {
    stubWorld({});

    await expect(
      repoPackSyncDeps(recordingPool().pool, ENV).reader.fileText(
        "acme/widgets",
        ".lore/agents/reviewer.md",
        "beef123",
      ),
    ).rejects.toThrow(
      new Error(
        "acme/widgets: cannot read .lore/agents/reviewer.md at beef123",
      ),
    );
  });
});

function recordingPool(): { pool: Pool; queries: Query[] } {
  const queries: Query[] = [];
  const pool = {
    query: async (text: string, params: unknown[] = []) => {
      queries.push({ text, params });

      return {
        rows: rowsAnswering(text),
        rowCount: text.includes("pipeline.task_leases") ? 1 : 0,
      };
    },
  } as unknown as Pool;

  return { pool, queries };
}

function stubWorld(given: Partial<World>): void {
  world = {
    refs: {},
    defaultBranches: {},
    trees: {},
    unavailable: [],
    floor: {},
    requested: [],
    floorPuts: [],
    ...given,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const text = await request.text();

      return url.host === "floor.test"
        ? floorAnswer(request.method, url.pathname, text)
        : gitHubAnswer(url, decodeURIComponent(url.pathname));
    }),
  );
}

function floorAnswer(method: string, path: string, text: string): Response {
  const name = path.replace("/agent-definitions/", "");

  if (method === "PUT") {
    world.floor[name] = JSON.parse(text);
    world.floorPuts.push({ path, body: JSON.parse(text) });

    return json(200, { id: name });
  }
  const body = world.floor[name] as unknown;

  return body === undefined
    ? json(404, { message: "Not Found" })
    : json(200, { id: name, body });
}

function gitHubAnswer(url: URL, path: string): Response {
  if (path.endsWith("/access_tokens")) {
    return json(201, { token: "ghs_test", expires_at: "2099-01-01T00:00:00Z" });
  }
  world.requested.push(path);

  return world.unavailable.includes(path)
    ? new Response('{"message":"upstream failure"}', {
        status: 502,
        headers: { "content-type": "application/json" },
      })
    : repositoryAnswer(url, path);
}

const REPOSITORY_ROUTES: [
  RegExp,
  (repo: string, rest: string, url: URL) => Response,
][] = [
  [/^$/, (repo) => repositoryInfo(repo)],
  [/^git\/ref\/heads\//, (repo, rest) => branchHead(repo, rest)],
  [/^git\/trees\//, (repo, rest) => treeListing(repo, rest)],
  [/./, (repo, rest, url) => fileContent(repo, rest, url)],
];

function repositoryAnswer(url: URL, path: string): Response {
  const [, repo, rest = ""] =
    /^\/repos\/([^/]+\/[^/]+)(?:\/(.+))?$/.exec(path) ?? [];
  const [, answer] = REPOSITORY_ROUTES.find(([pattern]) =>
    pattern.test(rest),
  ) as (typeof REPOSITORY_ROUTES)[number];

  return answer(repo, rest, url);
}

function repositoryInfo(repo: string): Response {
  return json(200, { default_branch: world.defaultBranches[repo] ?? "main" });
}

function branchHead(repo: string, rest: string): Response {
  const sha = world.refs[`${repo}@${rest.replace("git/ref/heads/", "")}`];

  return sha
    ? json(200, { object: { sha } })
    : json(404, { message: "Not Found" });
}

function treeListing(repo: string, rest: string): Response {
  const commit = rest.replace("git/trees/", "");

  return json(200, {
    truncated: false,
    tree: Object.keys(world.trees[`${repo}@${commit}`] ?? {}).map((path) => ({
      type: "blob",
      path,
    })),
  });
}

function fileContent(repo: string, rest: string, url: URL): Response {
  const text = (
    world.trees[`${repo}@${url.searchParams.get("ref") ?? ""}`] as
      Record<string, string> | undefined
  )?.[rest.replace(/^contents\//, "")];

  return text === undefined
    ? json(404, { message: `Unhandled ${rest}` })
    : json(200, {
        type: "file",
        encoding: "base64",
        content: Buffer.from(text).toString("base64"),
      });
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function rowsAnswering(text: string): unknown[] {
  if (text.includes("pipeline.task_leases") && text.startsWith("WITH")) {
    return [{ previous_holder: null }];
  }

  return text.startsWith("INSERT INTO lore.skill_definitions")
    ? [{ name: "stored" }]
    : [];
}
