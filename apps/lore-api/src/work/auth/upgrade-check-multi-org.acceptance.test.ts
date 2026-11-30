import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { reportUpgradeCheck, runUpgradeCheck } from "./upgrade-check.js";

const privateKeyPem = generateKeyPairSync("rsa", {
  modulusLength: 2048,
}).privateKey.export({ type: "pkcs8", format: "pem" }) as string;

interface FakeInstallation {
  id: number;
  login: string;
  members?: string;
  suspended?: boolean;
  mintStatus?: number;
  membersStatus?: number;
}

describe("Pre-upgrade check on an install that serves several organizations (FR-605 to FR-609)", () => {
  it("passes with the environment the upgrade-check Job has when GITHUB_ORGS names organizations and no installation id is set, minting a token and probing members for each listed organization's installation and for no other", async () => {
    const github = fakeGithub([
      { id: 11, login: "Acme", members: "read" },
      { id: 22, login: "globex", members: "write" },
      { id: 33, login: "outsider" },
    ]);

    const outcome = await runUpgradeCheck({
      env: jobEnv({ GITHUB_ORGS: "acme, Globex" }),
      fetch: github.fetch,
    });

    expect({ outcome, requests: github.requests }).toEqual({
      outcome: { problems: [], warnings: [] },
      requests: [
        "GET /app/installations?per_page=100",
        "POST /app/installations/11/access_tokens",
        "GET /orgs/acme/members?per_page=1 as token-11",
        "POST /app/installations/22/access_tokens",
        "GET /orgs/globex/members?per_page=1 as token-22",
      ],
    });
  });

  it.each(["", " , ", undefined])(
    "still reports GITHUB_APP_INSTALLATION_ID as not set, asking GitHub nothing, on an install for one organization whose GITHUB_ORGS is %j",
    async (list) => {
      const github = fakeGithub([{ id: 11, login: "acme", members: "read" }]);

      const outcome = await runUpgradeCheck({
        env: jobEnv({ GITHUB_ORGS: list }),
        fetch: github.fetch,
      });

      expect({ outcome, requests: github.requests }).toEqual({
        outcome: {
          problems: ["GITHUB_APP_INSTALLATION_ID is not set"],
          warnings: [],
        },
        requests: [],
      });
    },
  );

  it("warns, without failing the upgrade, when no listed organization has an active installation, naming the list and each organization that is not connected or suspended", async () => {
    const github = fakeGithub([
      { id: 11, login: "acme", members: "read", suspended: true },
      { id: 33, login: "outsider", members: "read" },
    ]);

    const outcome = await runUpgradeCheck({
      env: jobEnv({ GITHUB_ORGS: "acme,globex" }),
      fetch: github.fetch,
    });

    expect({ outcome, requests: github.requests }).toEqual({
      outcome: {
        problems: [],
        warnings: [
          "acme: the App's installation is suspended",
          "globex is listed in GITHUB_ORGS and the App is not installed there",
          "no listed organization (acme, globex) has an active installation",
        ],
      },
      requests: ["GET /app/installations?per_page=100"],
    });
  });

  it("fails the upgrade, naming the organization, for each listed organization's installation that lacks Members (read), whose token GitHub refuses to mint, or whose members GitHub refuses to list, and only warns for a listed organization that is not connected", async () => {
    const github = fakeGithub([
      { id: 11, login: "acme" },
      { id: 22, login: "globex", members: "read", mintStatus: 403 },
      { id: 44, login: "initech", members: "read", membersStatus: 403 },
    ]);

    const outcome = await runUpgradeCheck({
      env: jobEnv({ GITHUB_ORGS: "acme,globex,initech,umbrella" }),
      fetch: github.fetch,
    });

    expect(outcome).toEqual({
      problems: [
        "acme: installation lacks the Members (read) permission",
        "globex: minting an installation token failed with 403",
        "initech: listing members of initech failed with 403",
      ],
      warnings: [
        "umbrella is listed in GITHUB_ORGS and the App is not installed there",
      ],
    });
  });

  it("fails the upgrade when GitHub refuses the list of the App's installations, or does not answer", async () => {
    const refused = await runUpgradeCheck({
      env: jobEnv({ GITHUB_ORGS: "acme,globex" }),
      fetch: async () => new Response("{}", { status: 401 }),
    });
    const unreachable = await runUpgradeCheck({
      env: jobEnv({ GITHUB_ORGS: "acme,globex" }),
      fetch: async () => {
        throw new Error("connect ETIMEDOUT");
      },
    });

    expect({ refused, unreachable }).toEqual({
      refused: {
        problems: ["listing the App's installations failed with 401"],
        warnings: [],
      },
      unreachable: {
        problems: ["GitHub installation check failed: connect ETIMEDOUT"],
        warnings: [],
      },
    });
  });

  it("reads every page of the App's installations before deciding which listed organizations are connected", async () => {
    const github = fakeGithub(
      [
        { id: 33, login: "outsider" },
        { id: 22, login: "globex", members: "read" },
      ],
      1,
    );

    const outcome = await runUpgradeCheck({
      env: jobEnv({ GITHUB_ORGS: "acme,globex" }),
      fetch: github.fetch,
    });

    expect({ outcome, listRequests: github.requests.slice(0, 2) }).toEqual({
      outcome: {
        problems: [],
        warnings: [
          "acme is listed in GITHUB_ORGS and the App is not installed there",
        ],
      },
      listRequests: [
        "GET /app/installations?per_page=100",
        "GET /app/installations?per_page=100&page=2",
      ],
    });
  });

  it("fails the upgrade, naming both settings and asking GitHub about no installation, when GITHUB_ORGS does not contain GITHUB_ORG, as lore-api refuses to start", async () => {
    const outcome = await runUpgradeCheck({
      env: jobEnv({ GITHUB_ORG: "acme", GITHUB_ORGS: "globex,initech" }),
      fetch: fakeGithub([]).fetch,
    });

    expect(outcome.problems).toEqual([
      "GITHUB_ORGS must contain GITHUB_ORG (the primary organization)",
    ]);
  });

  it("prints warnings with the lore prefix and exits 0 when there is no problem, and exits 1 when there is one", () => {
    expect({
      warned: reportUpgradeCheck({
        problems: [],
        warnings: ["globex is not connected"],
      }),
      failed: reportUpgradeCheck({
        problems: ["acme: installation lacks the Members (read) permission"],
        warnings: ["globex is not connected"],
      }),
    }).toEqual({
      warned: {
        lines: ["[lore] warning: globex is not connected"],
        exitCode: 0,
      },
      failed: {
        lines: [
          "[lore] acme: installation lacks the Members (read) permission",
          "[lore] warning: globex is not connected",
        ],
        exitCode: 1,
      },
    });
  });
});

function jobEnv(
  organizations: Record<string, string | undefined>,
): Record<string, string | undefined> {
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
    GITHUB_HOST: "",
    LORE_API_URL: "https://lore-api.example",
    ...organizations,
  };
}

function fakeGithub(
  installations: FakeInstallation[],
  perPage = 100,
): { fetch: typeof fetch; requests: string[] } {
  const requests: string[] = [];
  const answer = async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(String(input));
    const bearer = String(
      (init?.headers as Record<string, string>).authorization,
    ).replace("Bearer ", "");
    const path = `${url.pathname}${url.search}`;
    const isJwt = bearer.split(".").length === 3;

    requests.push(
      `${init?.method ?? "GET"} ${path}${isJwt ? "" : ` as ${bearer}`}`,
    );

    return route(url, installations, perPage);
  };

  return { fetch: answer as typeof fetch, requests };
}

function route(
  url: URL,
  installations: FakeInstallation[],
  perPage: number,
): Response {
  if (url.pathname === "/app/installations") {
    return listPage(url, installations, perPage);
  }
  const minted = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
    url.pathname,
  );

  return minted
    ? mintAnswer(installations, Number(minted[1]))
    : membersAnswer(url, installations);
}

function membersAnswer(url: URL, installations: FakeInstallation[]): Response {
  const login = /^\/orgs\/([^/]+)\/members$/.exec(url.pathname)?.[1];
  const probed = installations.find(
    (installation) => installation.login.toLowerCase() === login,
  );

  return json([], probed?.membersStatus ?? 200);
}

function listPage(
  url: URL,
  installations: FakeInstallation[],
  perPage: number,
): Response {
  const page = Number(url.searchParams.get("page") ?? "1");
  const body = installations
    .slice((page - 1) * perPage, page * perPage)
    .map((installation) => ({
      id: installation.id,
      account: { login: installation.login },
      permissions: installation.members
        ? { members: installation.members }
        : {},
      suspended_at: installation.suspended ? "2026-11-01T00:00:00Z" : null,
    }));
  const more = page * perPage < installations.length;

  return new Response(JSON.stringify(body), {
    status: 200,
    headers: more
      ? {
          link: `<https://api.github.com/app/installations?per_page=100&page=${page + 1}>; rel="next"`,
        }
      : {},
  });
}

function mintAnswer(installations: FakeInstallation[], id: number): Response {
  const status =
    installations.find((installation) => installation.id === id)?.mintStatus ??
    201;

  return json({ token: `token-${id}` }, status);
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status });
}
