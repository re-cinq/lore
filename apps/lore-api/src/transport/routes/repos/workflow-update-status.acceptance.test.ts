import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PERSON_GITHUB_TOKEN,
  servedPersonServer,
  useServedPersonEnv,
  type Caller,
} from "../../http/served-person.fixtures.js";
import { workflowUpdateStatusRoute } from "./workflow-update-status.js";

const URL = "/api/repos/acme/app/workflow-update";
const ORIGINAL_FETCH = globalThis.fetch;
const OPEN_PULL = {
  number: 87,
  html_url: "https://github.com/acme/app/pull/87",
};

const APP_PRIVATE_KEY = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;
const INSTALLATION_TOKEN_URL =
  "https://api.github.com/app/installations/777/access_tokens";
const ACME_INSTALLATION = {
  installation_id: "777",
  account_login: "acme",
  suspended_at: null,
};

interface Seed {
  lastError?: string | null;
  pulls?: object[];
  pullsBody?: unknown;
  githubDown?: boolean;
  githubUnreachable?: boolean;
}

function world(seed: Seed = {}) {
  const served = servedPersonServer([
    workflowUpdateStatusRoute(() => served.pool),
  ]);
  const session = served.pool.query.bind(served.pool) as (
    sql: string,
  ) => Promise<{ rows: object[] }>;
  const github: Array<{ url: string; authorization: string }> = [];

  served.pool.query = (async (sql: string) => {
    const rows = rowsFor(String(sql), seed);

    return rows ? { rows } : session(sql);
  }) as never;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    github.push({
      url: String(input),
      authorization: new Headers(init?.headers).get("authorization") ?? "",
    });

    return githubAnswer(String(input), seed);
  }) as typeof fetch;

  return {
    get: (caller: Caller = "person") => served.get(caller, URL),
    github,
  };
}

function rowsFor(sql: string, seed: Seed): object[] | null {
  if (sql.includes("last_error")) {
    return [{ lastError: seed.lastError ?? null }];
  }

  return sql.includes("lower(account_login) = lower($1)")
    ? [ACME_INSTALLATION]
    : null;
}

function githubAnswer(url: string, seed: Seed): Response {
  if (url === INSTALLATION_TOKEN_URL) {
    return Response.json(
      { token: "ghs_acme_installation", expires_at: "2100-01-01T00:00:00Z" },
      { status: 201 },
    );
  }

  enforceTrue(
    !seed.githubUnreachable,
    TypeError,
    `fetch failed with Bearer ${PERSON_GITHUB_TOKEN}`,
  );

  return seed.githubDown
    ? new Response("bad gateway", { status: 502 })
    : Response.json("pullsBody" in seed ? seed.pullsBody : (seed.pulls ?? []));
}

describe("GET /api/repos/{owner}/{repo}/workflow-update", () => {
  useServedPersonEnv();
  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  it("answers the open pull request on the workflow branch, read on GitHub as the signed-in person", async () => {
    const lore = world({ pulls: [OPEN_PULL] });

    const answer = await lore.get();

    expect({ answer, github: lore.github }).toEqual({
      answer: {
        status: 200,
        body: {
          pull_request: {
            number: 87,
            url: "https://github.com/acme/app/pull/87",
          },
          error: null,
        },
      },
      github: [
        {
          url: "https://api.github.com/repos/acme/app/pulls?state=open&head=acme%3Alore%2Fidentity-token-workflow&per_page=1",
          authorization: `Bearer ${PERSON_GITHUB_TOKEN}`,
        },
      ],
    });
  });

  it("answers the error the workflow step recorded on the repository's row, without its prefix", async () => {
    const lore = world({
      lastError: "workflow: Error: GitHub refused the commit (403)",
    });

    expect(await lore.get()).toEqual({
      status: 200,
      body: { pull_request: null, error: "GitHub refused the commit (403)" },
    });
  });

  it("answers no pull request and no error for a repository with neither", async () => {
    const lore = world();

    expect(await lore.get()).toEqual({
      status: 200,
      body: { pull_request: null, error: null },
    });
  });

  it("answers no error when the row's error is another step's", async () => {
    const lore = world({ lastError: "webhook: hook could not be created" });

    expect(await lore.get()).toEqual({
      status: 200,
      body: { pull_request: null, error: null },
    });
  });

  it("answers no pull request, and still the recorded error, when GitHub cannot be read", async () => {
    const lore = world({
      lastError: "workflow: Error: branch is not Lore's own",
      githubDown: true,
    });

    expect(await lore.get()).toEqual({
      status: 200,
      body: { pull_request: null, error: "branch is not Lore's own" },
    });
  });

  it("answers a caller that is no person the open pull request, read with the installation token of the repository's owner on an install that holds only the App's credentials", async () => {
    process.env.GITHUB_APP_ID = "999";
    process.env.GITHUB_APP_PRIVATE_KEY = APP_PRIVATE_KEY;
    delete process.env.GITHUB_TOKEN;
    delete process.env.GITHUB_APP_INSTALLATION_ID;
    const lore = world({ pulls: [OPEN_PULL] });

    const answer = await lore.get("service");

    expect({
      answer,
      pullReads: lore.github
        .filter(({ url }) => url.includes("/pulls?"))
        .map(({ authorization }) => authorization),
      tokensMinted: lore.github.filter(
        ({ url }) => url === INSTALLATION_TOKEN_URL,
      ).length,
    }).toEqual({
      answer: {
        status: 200,
        body: {
          pull_request: {
            number: 87,
            url: "https://github.com/acme/app/pull/87",
          },
          error: null,
        },
      },
      pullReads: ["Bearer ghs_acme_installation"],
      tokensMinted: 1,
    });
  });

  it("answers no pull request when what GitHub lists is not a pull request with a whole number and a web URL", async () => {
    const answers = [];

    for (const pull of [
      {},
      { number: "87", html_url: OPEN_PULL.html_url },
      { number: 8.7, html_url: OPEN_PULL.html_url },
      { number: 87, html_url: "not a url" },
      { number: 87, html_url: "javascript:alert(1)" },
    ]) {
      answers.push((await world({ pulls: [pull] }).get()).body);
    }

    expect(answers).toEqual([
      { pull_request: null, error: null },
      { pull_request: null, error: null },
      { pull_request: null, error: null },
      { pull_request: null, error: null },
      { pull_request: null, error: null },
    ]);
  });

  it("takes a pull listing that is no list for a failed read: no pull request, and one warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const answers = [
      (await world({ pullsBody: {} }).get()).body,
      (await world({ pullsBody: null }).get()).body,
    ];

    expect({
      answers,
      warnings: warn.mock.calls.map((args) => args.join(" ")),
    }).toEqual({
      answers: [
        { pull_request: null, error: null },
        { pull_request: null, error: null },
      ],
      warnings: [
        "[workflow-update] acme/app: the open pull request could not be read (ZodError)",
        "[workflow-update] acme/app: the open pull request could not be read (ZodError)",
      ],
    });
  });

  it("warns once for a pull request read that failed, naming the repository and GitHub's status or the failure's class, and never the token or what GitHub or the failure said", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await world({ githubDown: true }).get();
    await world({ githubUnreachable: true }).get();
    await world({ pulls: [{}] }).get();
    await world({ pulls: [OPEN_PULL] }).get();
    const warnings = warn.mock.calls.map((args) => args.join(" "));

    expect({
      warnings,
      namesTheToken: warnings.some((text) =>
        text.includes(PERSON_GITHUB_TOKEN),
      ),
    }).toEqual({
      warnings: [
        "[workflow-update] acme/app: the open pull request could not be read (GitHub answered 502)",
        "[workflow-update] acme/app: the open pull request could not be read (TypeError)",
        "[workflow-update] acme/app: the open pull request could not be read (ZodError)",
      ],
      namesTheToken: false,
    });
  });
});
