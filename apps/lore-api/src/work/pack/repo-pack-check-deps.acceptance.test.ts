import { generateKeyPairSync } from "node:crypto";
import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { repoPackCheckDeps } from "./production-pack-deps.js";
import { checkRepoPack } from "./repo-pack-check.js";
import {
  TRIAGE_AGENT_TEXT,
  TRIAGE_PIPELINE_TEXT,
} from "./pack-fakes.fixtures.js";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ENV = {
  GITHUB_APP_ID: "12345",
  GITHUB_APP_PRIVATE_KEY: privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString(),
  GITHUB_APP_INSTALLATION_ID: "99999999",
};
const NO_INSTALLATIONS = {
  query: async () => ({ rows: [] }),
} as unknown as Pool;
const MODEL_ONLY = "---\nmodel: claude-opus-5-5\n---\n";

interface GitHubState {
  trees: Record<string, Record<string, string>>;
  pulls: Record<string, { head: string; files: string[] }>;
  checkRuns: unknown[];
}

const GITHUB: GitHubState = {
  trees: {
    "acme/widgets@beef123": { ".lore/agents/triager.md": MODEL_ONLY },
    "acme/lore-pack@pack-head": {
      "triage/assembly-line.yaml": TRIAGE_PIPELINE_TEXT,
      "triage/agents/triager.md": TRIAGE_AGENT_TEXT,
    },
  },
  pulls: {
    "acme/widgets#7": { head: "beef123", files: [".lore/agents/triager.md"] },
  },
  checkRuns: [],
};

describe("repoPackCheckDeps", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    GITHUB.checkRuns.length = 0;
  });

  it("passes pull request 7 of acme/widgets, whose .lore/agents/triager.md sets only the model of the agent triager that the organisation pack acme/lore-pack declares, and writes a successful lore/pack check run on beef123", async () => {
    stubGitHub();

    const result = await checkRepoPack(
      repoPackCheckDeps(NO_INSTALLATIONS, {
        ...ENV,
        LORE_PACK_REPO: "acme/lore-pack",
        LORE_PACK_REF: "main",
      }),
      { repo: "acme/widgets", pullNumber: 7 },
    );

    expect({ result, checkRuns: GITHUB.checkRuns }).toEqual({
      result: { status: "passed", refused: [] },
      checkRuns: [
        expect.objectContaining({
          name: "lore/pack",
          head_sha: "beef123",
          status: "completed",
          conclusion: "success",
        }),
      ],
    });
  });

  it("fails the same pull request with a failure check run naming .lore/agents/triager.md when LORE_PACK_REPO is unset, since Lore ships no agent triager", async () => {
    stubGitHub();

    const result = await checkRepoPack(
      repoPackCheckDeps(NO_INSTALLATIONS, ENV),
      {
        repo: "acme/widgets",
        pullNumber: 7,
      },
    );

    expect({ result, checkRuns: GITHUB.checkRuns }).toEqual({
      result: {
        status: "failed",
        refused: [
          { path: ".lore/agents/triager.md", reason: expect.any(String) },
        ],
      },
      checkRuns: [
        expect.objectContaining({
          name: "lore/pack",
          head_sha: "beef123",
          conclusion: "failure",
          output: expect.objectContaining({
            summary: expect.stringContaining("`.lore/agents/triager.md`"),
          }),
        }),
      ],
    });
  });

  it("leaves the floor alone: with a floor configured, no request of the check goes to floor.test and its only write besides the installation token is the lore/pack check run on acme/widgets", async () => {
    stubGitHub();

    await checkRepoPack(
      repoPackCheckDeps(NO_INSTALLATIONS, {
        ...ENV,
        LORE_PACK_REPO: "acme/lore-pack",
        LORE_PACK_REF: "main",
        FLOOR_API_URL: "http://floor.test",
        FLOOR_SERVICE_TOKEN: "floor-token",
      }),
      { repo: "acme/widgets", pullNumber: 7 },
    );

    const requests = vi
      .mocked(fetch)
      .mock.calls.map(([input, init]) => new Request(input, init));

    expect({
      floor: requests.filter(({ url }) => new URL(url).host === "floor.test")
        .length,
      writes: requests
        .filter(({ method }) => method !== "GET")
        .map(({ url }) => new URL(url).pathname)
        .filter((path) => !path.endsWith("/access_tokens")),
    }).toEqual({ floor: 0, writes: ["/repos/acme/widgets/check-runs"] });
  });

  it("answers unknown and writes no check run for pull request 404, which acme/widgets does not have", async () => {
    stubGitHub();

    const result = await checkRepoPack(
      repoPackCheckDeps(NO_INSTALLATIONS, ENV),
      {
        repo: "acme/widgets",
        pullNumber: 404,
      },
    );

    expect({ result, checkRuns: GITHUB.checkRuns }).toEqual({
      result: { status: "unknown", refused: [] },
      checkRuns: [],
    });
  });
});

function stubGitHub(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const path = decodeURIComponent(new URL(request.url).pathname);
      const text = await request.text();
      const body: unknown = text ? JSON.parse(text) : null;

      return answer(request.method, path, new URL(request.url), body);
    }),
  );
}

function answer(
  method: string,
  path: string,
  url: URL,
  body: unknown,
): Response {
  if (path.endsWith("/access_tokens")) {
    return json(201, { token: "ghs_test", expires_at: "2099-01-01T00:00:00Z" });
  }
  const [, repo, rest] = /^\/repos\/([^/]+\/[^/]+)\/(.+)$/.exec(path) ?? [];

  if (method === "POST" && rest === "check-runs") {
    GITHUB.checkRuns.push(body);

    return json(201, { id: 1 });
  }

  return pullAnswer(repo, rest) ?? gitAnswer(repo, rest, url);
}

function pullAnswer(repo: string, rest: string): Response | null {
  const [, number, files] = /^pulls\/(\d+)(\/files)?$/.exec(rest) ?? [];

  if (!number) {
    return null;
  }
  const pull = GITHUB.pulls[`${repo}#${number}`] as
    GitHubState["pulls"][string] | undefined;

  if (!pull) {
    return json(404, { message: "Not Found" });
  }

  return files
    ? json(
        200,
        pull.files.map((filename) => ({ filename, status: "added" })),
      )
    : json(200, pullDocument(Number(number), pull.head));
}

function pullDocument(number: number, sha: string) {
  return {
    number,
    state: "open",
    title: "A pack change",
    html_url: `https://github.com/acme/widgets/pull/${String(number)}`,
    user: { login: "dev" },
    head: { sha, ref: "pack-change", repo: { full_name: "acme/widgets" } },
    base: { ref: "main", repo: { full_name: "acme/widgets" } },
  };
}

function gitAnswer(repo: string, rest: string, url: URL): Response {
  if (rest === "git/ref/heads/main") {
    return json(200, { object: { sha: "pack-head" } });
  }

  if (rest.endsWith("/check-runs")) {
    return json(200, { total_count: 0, check_runs: [] });
  }
  const [, treeSha] = /^git\/trees\/(.+)$/.exec(rest) ?? [];

  if (treeSha) {
    return json(200, {
      truncated: false,
      tree: Object.keys(GITHUB.trees[`${repo}@${treeSha}`]).map((path) => ({
        type: "blob",
        path,
      })),
    });
  }

  return fileAnswer(repo, rest, url);
}

function fileAnswer(repo: string, rest: string, url: URL): Response {
  const path = rest.replace(/^contents\//, "");
  const ref = url.searchParams.get("ref") ?? "";
  const text = (
    GITHUB.trees[`${repo}@${ref}`] as Record<string, string> | undefined
  )?.[path];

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
