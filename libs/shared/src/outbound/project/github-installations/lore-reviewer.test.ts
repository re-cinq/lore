import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  loreReviewerGitHub,
  reviewerGitHubFor,
  reviewerInstallationFor,
} from "./lore-reviewer.js";

const ORIGINAL_FETCH = globalThis.fetch;
const PRIVATE_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();
const JSON_HEADERS = { "content-type": "application/json" };
const ANSWERS: Record<string, unknown> = {
  "/api/v3/app/installations/7/access_tokens": {
    token: "ghs_reviewer",
    expires_at: "2999-01-01T00:00:00Z",
    permissions: {},
    repository_selection: "all",
  },
  "/api/v3/repos/acme/app/issues/1": { labels: [] },
};

describe("reviewerInstallationFor", () => {
  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it("looks the owner up once via GET /orgs/{owner}/installation and caches the id", async () => {
    const paths: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);

      paths.push(new URL(url).pathname);

      return new Response(JSON.stringify({ id: 2002 }), {
        status: 200,
        headers: JSON_HEADERS,
      });
    }) as typeof fetch;
    const env = {
      LORE_REVIEWER_APP_ID: "200",
      LORE_REVIEWER_APP_PRIVATE_KEY: PRIVATE_KEY,
    };

    expect([
      await reviewerInstallationFor("cached-org", env),
      await reviewerInstallationFor("cached-org", env),
      paths,
    ]).toEqual([2002, 2002, ["/orgs/cached-org/installation"]]);
  });

  it("is null when GitHub answers 404 for the owner", async () => {
    globalThis.fetch = vi.fn(
      async () => new Response("{}", { status: 404, headers: JSON_HEADERS }),
    ) as typeof fetch;

    expect(
      await reviewerInstallationFor("missing-org", {
        LORE_REVIEWER_APP_ID: "200",
        LORE_REVIEWER_APP_PRIVATE_KEY: PRIVATE_KEY,
      }),
    ).toBeNull();
  });
});

describe("loreReviewerGitHub", () => {
  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it("asks ghe.example.com for the reviewer's token and an issue's labels when GITHUB_HOST is ghe.example.com", async () => {
    const asked: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : String(input));

      asked.push(`${url.host}${url.pathname}`);

      return new Response(JSON.stringify(ANSWERS[url.pathname] ?? []), {
        status: 200,
        headers: JSON_HEADERS,
      });
    }) as typeof fetch;
    const github = loreReviewerGitHub({
      LORE_REVIEWER_APP_ID: "42",
      LORE_REVIEWER_APP_PRIVATE_KEY: PRIVATE_KEY,
      LORE_REVIEWER_APP_INSTALLATION_ID: "7",
      GITHUB_HOST: "ghe.example.com",
    });

    await github?.getIssueLabels("acme/app", 1);

    expect(asked).toEqual([
      "ghe.example.com/api/v3/app/installations/7/access_tokens",
      "ghe.example.com/api/v3/repos/acme/app/issues/1",
    ]);
  });

  it("builds a configured client from the three LORE_REVIEWER_APP_* values", () => {
    const github = loreReviewerGitHub({
      LORE_REVIEWER_APP_ID: "42",
      LORE_REVIEWER_APP_PRIVATE_KEY: "key",
      LORE_REVIEWER_APP_INSTALLATION_ID: "7",
    });

    expect(github?.isConfigured()).toBe(true);
  });

  it("is null when the installation id is missing, so the loop knows it has no reviewer", () => {
    expect(
      loreReviewerGitHub({
        LORE_REVIEWER_APP_ID: "42",
        LORE_REVIEWER_APP_PRIVATE_KEY: "key",
      }),
    ).toBeNull();
  });
});

describe("reviewerGitHubFor", () => {
  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it("uses the static installation id only for GITHUB_ORG and looks other owners up", async () => {
    const paths: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);

      paths.push(new URL(url).pathname);

      return new Response(JSON.stringify({ id: 3003 }), {
        status: 200,
        headers: JSON_HEADERS,
      });
    }) as typeof fetch;
    const env = {
      LORE_REVIEWER_APP_ID: "200",
      LORE_REVIEWER_APP_PRIVATE_KEY: PRIVATE_KEY,
      LORE_REVIEWER_APP_INSTALLATION_ID: "1001",
      GITHUB_ORG: "primary-org",
    };

    expect([
      (await reviewerGitHubFor("primary-org/app", env))?.isConfigured(),
      (await reviewerGitHubFor("other-org/app", env))?.isConfigured(),
      paths,
    ]).toEqual([true, true, ["/orgs/other-org/installation"]]);
  });

  it("is null when the reviewer App is not installed on the owner", async () => {
    globalThis.fetch = vi.fn(
      async () => new Response("{}", { status: 404, headers: JSON_HEADERS }),
    ) as typeof fetch;

    expect(
      await reviewerGitHubFor("gone-org/app", {
        LORE_REVIEWER_APP_ID: "200",
        LORE_REVIEWER_APP_PRIVATE_KEY: PRIVATE_KEY,
      }),
    ).toBeNull();
  });
});

describe("reviewerGitHubFor refusals", () => {
  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it("is null without asking GitHub when the reviewer App's private key is missing", async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ id: 4004 }), {
          status: 200,
          headers: JSON_HEADERS,
        }),
    );

    globalThis.fetch = fetchSpy as typeof fetch;

    expect([
      await reviewerGitHubFor("other-org/app", {
        LORE_REVIEWER_APP_ID: "200",
        LORE_REVIEWER_APP_INSTALLATION_ID: "1001",
        GITHUB_ORG: "other-org",
      }),
      fetchSpy.mock.calls.length,
    ]).toEqual([null, 0]);
  });

  it("rejects, building no client, when GitHub refuses the reviewer App's JWT (401)", async () => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ message: "Bad credentials" }), {
          status: 401,
          headers: JSON_HEADERS,
        }),
    ) as typeof fetch;

    await expect(
      reviewerGitHubFor("unauthorized-org/app", {
        LORE_REVIEWER_APP_ID: "200",
        LORE_REVIEWER_APP_PRIVATE_KEY: PRIVATE_KEY,
      }),
    ).rejects.toMatchObject({ status: 401 });
  });

  it("rejects on a GitHub 403 and caches nothing, so the next lookup asks again", async () => {
    const statuses = [403, 404];
    const paths: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);

      paths.push(new URL(url).pathname);

      return new Response("{}", {
        status: statuses.shift() ?? 404,
        headers: JSON_HEADERS,
      });
    }) as typeof fetch;
    const env = {
      LORE_REVIEWER_APP_ID: "200",
      LORE_REVIEWER_APP_PRIVATE_KEY: PRIVATE_KEY,
    };

    await expect(reviewerGitHubFor("flaky-org/app", env)).rejects.toMatchObject(
      { status: 403 },
    );
    expect([await reviewerGitHubFor("flaky-org/app", env), paths]).toEqual([
      null,
      ["/orgs/flaky-org/installation", "/orgs/flaky-org/installation"],
    ]);
  });

  it("is null when GitHub answers 200 with something that is not an installation", async () => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ message: "not an installation" }), {
          status: 200,
          headers: JSON_HEADERS,
        }),
    ) as typeof fetch;

    expect(
      await reviewerGitHubFor("odd-org/app", {
        LORE_REVIEWER_APP_ID: "200",
        LORE_REVIEWER_APP_PRIVATE_KEY: PRIVATE_KEY,
      }),
    ).toBeNull();
  });
});

describe("case-insensitive owner matching", () => {
  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it("matches GITHUB_ORG and the cache key case-insensitively", async () => {
    const paths: string[] = [];
    const fakeFetch: typeof fetch = async (input) => {
      const url = input instanceof Request ? input.url : String(input);

      paths.push(new URL(url).pathname);

      return new Response(JSON.stringify({ id: 77 }), {
        status: 200,
        headers: JSON_HEADERS,
      });
    };

    globalThis.fetch = fakeFetch;
    const env = {
      LORE_REVIEWER_APP_ID: "123",
      LORE_REVIEWER_APP_PRIVATE_KEY: PRIVATE_KEY,
      LORE_REVIEWER_APP_INSTALLATION_ID: "555",
      GITHUB_ORG: "primary-org",
    };

    const homeClient = await reviewerGitHubFor("Primary-Org/app", env);

    expect([homeClient?.isConfigured(), paths]).toEqual([true, []]);

    const first = await reviewerInstallationFor("Other-Org", env);
    const second = await reviewerInstallationFor("other-org", env);

    expect([first, second, paths]).toEqual([
      77,
      77,
      ["/orgs/Other-Org/installation"],
    ]);
  });
});
