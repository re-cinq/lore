import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { runUpgradeCheck } from "./upgrade-check.js";

const privateKeyPem = generateKeyPairSync("rsa", {
  modulusLength: 2048,
}).privateKey.export({ type: "pkcs8", format: "pem" }) as string;

describe("The pre-upgrade check never waits for GitHub without an end (FR-610, FR-611)", () => {
  it("ends with a problem naming the request GitHub did not answer, and abandons that request, when the configured installation's lookup never settles", async () => {
    const pending = neverAnswers();

    const outcome = await runUpgradeCheck({
      env: checkEnv({ GITHUB_APP_INSTALLATION_ID: "42" }),
      fetch: pending.fetch,
      limits: { requestMs: 1, deadlineMs: 60_000 },
    });

    expect({ outcome, abandoned: pending.abandoned() }).toEqual({
      outcome: {
        problems: [
          "GitHub installation check failed: GitHub did not answer GET /app/installations/42 within 0.001 seconds",
        ],
        warnings: [],
      },
      abandoned: [true],
    });
  });

  it("ends with a problem naming the request GitHub did not answer when the list of the App's installations never settles on an install for several organizations", async () => {
    const pending = neverAnswers();

    const outcome = await runUpgradeCheck({
      env: checkEnv({ GITHUB_ORGS: "acme,globex" }),
      fetch: pending.fetch,
      limits: { requestMs: 1, deadlineMs: 60_000 },
    });

    expect({ outcome, abandoned: pending.abandoned() }).toEqual({
      outcome: {
        problems: [
          "GitHub installation check failed: GitHub did not answer GET /app/installations within 0.001 seconds",
        ],
        warnings: [],
      },
      abandoned: [true],
    });
  });

  it("ends with a problem naming the request when GitHub answers with headers and a body that never ends", async () => {
    const endlessBody = (async () =>
      new Response(new ReadableStream({ start() {} }))) as typeof fetch;

    const outcome = await runUpgradeCheck({
      env: checkEnv({ GITHUB_ORGS: "acme,globex" }),
      fetch: endlessBody,
      limits: { requestMs: 1, deadlineMs: 60_000 },
    });

    expect(outcome.problems).toEqual([
      "GitHub installation check failed: GitHub did not answer GET /app/installations within 0.001 seconds",
    ]);
  });

  it("stops asking GitHub once the whole check's deadline has passed, however many organizations are listed, and fails naming the request it did not make", async () => {
    const clock = { now: 0 };
    const asked: string[] = [];
    const slowGithub = (async (input: Parameters<typeof fetch>[0]) => {
      const { pathname } = new URL(String(input));

      asked.push(pathname);
      clock.now += 50_000;

      return answerFor(pathname, ["acme", "globex", "initech", "umbrella"]);
    }) as typeof fetch;

    const outcome = await runUpgradeCheck({
      env: checkEnv({ GITHUB_ORGS: "acme,globex,initech,umbrella" }),
      fetch: slowGithub,
      limits: {
        requestMs: 10_000,
        deadlineMs: 120_000,
        now: () => clock.now,
      },
    });

    expect({ outcome, asked }).toEqual({
      outcome: {
        problems: [
          "GitHub installation check failed: the check did not finish within 120 seconds: it stopped before POST /app/installations/2/access_tokens",
        ],
        warnings: [],
      },
      asked: [
        "/app/installations",
        "/app/installations/1/access_tokens",
        "/orgs/acme/members",
      ],
    });
  });

  it("reads a list of the App's installations that is longer than 20 pages to its last page", async () => {
    const pagesAsked: string[] = [];
    const twentyFivePages = (async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(String(input));

      if (url.pathname !== "/app/installations") {
        return answerFor(url.pathname, ["globex"]);
      }
      const page = Number(url.searchParams.get("page") ?? "1");

      pagesAsked.push(String(page));

      return new Response(
        JSON.stringify([
          {
            id: page,
            account: { login: page === 25 ? "globex" : `other-${page}` },
            permissions: { members: "read" },
          },
        ]),
        {
          headers:
            page < 25
              ? {
                  link: `<https://api.github.com/app/installations?per_page=100&page=${page + 1}>; rel="next"`,
                }
              : {},
        },
      );
    }) as typeof fetch;

    const outcome = await runUpgradeCheck({
      env: checkEnv({ GITHUB_ORG: "globex", GITHUB_ORGS: "globex" }),
      fetch: twentyFivePages,
    });

    expect({ outcome, pagesAsked: pagesAsked.length }).toEqual({
      outcome: { problems: [], warnings: [] },
      pagesAsked: 25,
    });
  });
});

function checkEnv(
  organizations: Record<string, string>,
): Record<string, string> {
  return {
    GITHUB_APP_ID: "12345",
    GITHUB_APP_PRIVATE_KEY: privateKeyPem,
    GITHUB_APP_CLIENT_ID: "Iv1.app-client",
    GITHUB_APP_CLIENT_SECRET: "app-client-secret",
    LORE_USER_TOKEN_ENCRYPTION_KEY: "ab".repeat(32),
    GITHUB_APP_WEBHOOK_SECRET: "app-webhook-secret",
    GITHUB_OAUTH_CLIENT_ID: "oauth-client",
    GITHUB_OAUTH_CLIENT_SECRET: "oauth-secret",
    GITHUB_ORG: "acme",
    ...organizations,
  };
}

function neverAnswers(): { fetch: typeof fetch; abandoned: () => boolean[] } {
  const signals: AbortSignal[] = [];
  const pending = ((_input: unknown, init?: RequestInit) => {
    if (init?.signal) {
      signals.push(init.signal);
    }

    return new Promise<Response>(() => {});
  }) as typeof fetch;

  return {
    fetch: pending,
    abandoned: () => signals.map((signal) => signal.aborted),
  };
}

function answerFor(pathname: string, logins: string[]): Response {
  if (pathname === "/app/installations") {
    return new Response(
      JSON.stringify(
        logins.map((login, index) => ({
          id: index + 1,
          account: { login },
          permissions: { members: "read" },
        })),
      ),
    );
  }

  return new Response(
    JSON.stringify(pathname.endsWith("/access_tokens") ? { token: "t" } : []),
  );
}
