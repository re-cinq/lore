import { Octokit } from "octokit";
import { afterEach, describe, expect, it } from "vitest";
import { InMemoryGithubInstallations } from "../github-installations/github-installations-memory.js";
import { guardAppClient, setAppClientWriteGuard } from "./app-client-guard.js";
import {
  buildOctokit,
  installationIdFor,
  octokitOptions,
} from "./platform-github-auth.js";

const ORIGINAL_FETCH = globalThis.fetch;
const GITHUB_ENV_KEYS = [
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_INSTALLATION_ID",
  "GITHUB_TOKEN",
  "GITHUB_HOST",
] as const;
const ORIGINAL_GITHUB_ENV: Partial<
  Record<(typeof GITHUB_ENV_KEYS)[number], string>
> = Object.fromEntries(GITHUB_ENV_KEYS.map((key) => [key, process.env[key]]));

describe("octokitOptions", () => {
  it("returns https://api.github.com when GITHUB_HOST is unset", () => {
    expect(octokitOptions({})).toEqual({ baseUrl: "https://api.github.com" });
  });

  it("returns https://ghe.example.com/api/v3 for host ghe.example.com", () => {
    expect(octokitOptions({ GITHUB_HOST: "ghe.example.com" })).toEqual({
      baseUrl: "https://ghe.example.com/api/v3",
    });
  });

  it("sends 7 writes inside one test's 5 seconds when LORE_GITHUB_CLIENT_WAITS is off", async () => {
    const written: string[] = [];
    const client = new Octokit({
      ...octokitOptions({ LORE_GITHUB_CLIENT_WAITS: "off" }),
      auth: "ghs_no_waits",
      request: {
        fetch: async (url: string) => {
          written.push(new URL(url).pathname);

          return Response.json({}, { status: 201 });
        },
      },
    });

    await Promise.all(
      LABELS.map((name) =>
        client.request("POST /repos/acme/widgets/labels", { name }),
      ),
    );

    expect(written).toEqual(LABELS.map(() => "/repos/acme/widgets/labels"));
  }, 5000);

  it("asks GitHub 4 times for a read that keeps failing, inside one test's 5 seconds, when LORE_GITHUB_CLIENT_WAITS is off", async () => {
    const asked: string[] = [];
    const client = new Octokit({
      ...octokitOptions({ LORE_GITHUB_CLIENT_WAITS: "off" }),
      auth: "ghs_no_waits",
      log: SILENT,
      request: {
        fetch: async (url: string) => {
          asked.push(new URL(url).pathname);

          return Response.json({ message: "boom" }, { status: 500 });
        },
      },
    });

    await expect(client.request("GET /repos/acme/widgets")).rejects.toThrow(
      "boom",
    );

    expect(asked).toEqual(REPO_READS);
  }, 5000);

  it("keeps the client's own waits when LORE_GITHUB_CLIENT_WAITS is on", () => {
    expect(octokitOptions({ LORE_GITHUB_CLIENT_WAITS: "on" })).toEqual({
      baseUrl: "https://api.github.com",
    });
  });

  it.each(["false", "0", "OFF", ""])(
    "refuses LORE_GITHUB_CLIENT_WAITS=%j",
    (throttle) => {
      expect(() =>
        octokitOptions({ LORE_GITHUB_CLIENT_WAITS: throttle }),
      ).toThrow(
        new Error(
          `LORE_GITHUB_CLIENT_WAITS must be "on" or "off"; got "${throttle}"`,
        ),
      );
    },
  );
});

const REPO_READS = Array.from({ length: 4 }, () => "/repos/acme/widgets");
const SILENT = { debug() {}, info() {}, warn() {}, error() {} };
const LABELS = ["one", "two", "three", "four", "five", "six", "seven"];

describe("buildOctokit write guard", () => {
  afterEach(() => {
    setAppClientWriteGuard(null);
    globalThis.fetch = ORIGINAL_FETCH;
    restoreGithubEnv();
  });

  it("guards a client built from the process env, but not one built from a caller's own env", async () => {
    const guardedMethods: string[] = [];
    const sentPaths: string[] = [];

    setAppClientWriteGuard((method) => {
      guardedMethods.push(method);
      throw new Error("guarded");
    });
    globalThis.fetch = stubGithubFetch(sentPaths);
    clearGithubEnv();

    const own = await buildOctokit(
      { GITHUB_TOKEN: "person-token" },
      { throttle: { enabled: false } },
    );

    await own.request("POST /repos/o/r/git/refs", {
      ref: "refs/heads/x",
      sha: "abc",
    });
    expect({ guardedMethods: [...guardedMethods], sentPaths }).toEqual({
      guardedMethods: [],
      sentPaths: ["POST /repos/o/r/git/refs"],
    });

    process.env.GITHUB_TOKEN = "service-token";
    const app = await buildOctokit(process.env, {
      throttle: { enabled: false },
    });

    await expect(
      app.request("POST /repos/o/r/git/refs", {
        ref: "refs/heads/x",
        sha: "abc",
      }),
    ).rejects.toThrow("guarded");
    expect({ guardedMethods, sentPaths }).toEqual({
      guardedMethods: ["POST"],
      sentPaths: ["POST /repos/o/r/git/refs"],
    });
  });
});

describe("guardAppClient", () => {
  afterEach(() => {
    setAppClientWriteGuard(null);
  });

  it("checks writes but lets GET, HEAD and the installation-token mint pass", async () => {
    const checkedMethods: string[] = [];
    const sentPaths: string[] = [];

    setAppClientWriteGuard((method) => {
      checkedMethods.push(method);
      throw new Error("guarded");
    });
    const client = guardAppClient(
      new Octokit({
        auth: "app-token",
        request: { fetch: stubGithubFetch(sentPaths) },
        throttle: { enabled: false },
      }),
    );

    await client.request("GET /repos/o/r");
    await client.request("HEAD /repos/o/r");
    await client.request(
      "POST /app/installations/{installation_id}/access_tokens",
      { installation_id: 42 },
    );
    expect({ checkedMethods: [...checkedMethods], sentPaths }).toEqual({
      checkedMethods: [],
      sentPaths: [
        "GET /repos/o/r",
        "HEAD /repos/o/r",
        "POST /app/installations/42/access_tokens",
      ],
    });

    await expect(client.request("PATCH /repos/o/r")).rejects.toThrow("guarded");
    expect({ checkedMethods, sentPaths }).toEqual({
      checkedMethods: ["PATCH"],
      sentPaths: [
        "GET /repos/o/r",
        "HEAD /repos/o/r",
        "POST /app/installations/42/access_tokens",
      ],
    });
  });
});

describe("installationIdFor", () => {
  it("refuses a suspended owner with installation_suspended even on a single-org install, instead of falling back to GITHUB_APP_INSTALLATION_ID", async () => {
    const installations = new InMemoryGithubInstallations(
      () => new Date("2026-09-10T20:00:00.000Z"),
    );

    await installations.upsert({
      installationId: "82222222",
      accountLogin: "re-cinq",
      accountType: "Organization",
      repositorySelection: "all",
      suspendedAt: new Date("2026-11-20T00:00:00.000Z"),
    });

    await expect(
      installationIdFor(installations, "re-cinq/lore", {
        GITHUB_APP_ID: "12345",
        GITHUB_APP_INSTALLATION_ID: "99999999",
      }),
    ).rejects.toThrow(/installation_suspended.*re-cinq/);
  });

  it("returns undefined without consulting the registry when GITHUB_APP_ID is unset, even on a multi-org install with recorded, suspended, and new owners", async () => {
    const installations = new InMemoryGithubInstallations(
      () => new Date("2026-09-10T20:00:00.000Z"),
    );

    await installations.upsert({
      installationId: "81111111",
      accountLogin: "acme-corp",
      accountType: "Organization",
      repositorySelection: "all",
      suspendedAt: null,
    });
    await installations.upsert({
      installationId: "82222222",
      accountLogin: "re-cinq",
      accountType: "Organization",
      repositorySelection: "all",
      suspendedAt: new Date("2026-11-20T00:00:00.000Z"),
    });
    const tokenOnlyEnv = { GITHUB_ORGS: "acme-corp,re-cinq,third-org" };

    expect({
      recordedOwner: await installationIdFor(
        installations,
        "acme-corp/service",
        tokenOnlyEnv,
      ),
      suspendedOwner: await installationIdFor(
        installations,
        "re-cinq/lore",
        tokenOnlyEnv,
      ),
      thirdOwner: await installationIdFor(
        installations,
        "third-org/tool",
        tokenOnlyEnv,
      ),
    }).toEqual({
      recordedOwner: undefined,
      suspendedOwner: undefined,
      thirdOwner: undefined,
    });
  });

  it("falls back for an unrecorded owner when GITHUB_ORGS holds only commas and spaces, and throws organization_not_connected once it names an organization", async () => {
    const installations = new InMemoryGithubInstallations(
      () => new Date("2026-11-21T00:00:00.000Z"),
    );
    const unlisted = { GITHUB_APP_ID: "12345", GITHUB_ORGS: " , ," };
    const listed = { GITHUB_APP_ID: "12345", GITHUB_ORGS: "acme-corp" };

    expect(
      await installationIdFor(installations, "acme-corp/service", unlisted),
    ).toBeUndefined();
    await expect(
      installationIdFor(installations, "acme-corp/service", listed),
    ).rejects.toThrow(
      "organization_not_connected: no GitHub App installation is recorded for organization acme-corp",
    );
  });
});

function stubGithubFetch(sentPaths: string[]): typeof fetch {
  return async (input, init) => {
    const url = requestUrl(input);
    const method = requestMethod(input, init);

    if (
      !url.pathname.startsWith("/repos/") &&
      !url.pathname.startsWith("/app/installations/")
    ) {
      return new Response('{"message":"not found"}', {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }
    sentPaths.push(`${method} ${url.pathname}`);

    return new Response(method === "HEAD" ? null : "{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}

function requestUrl(input: RequestInfo | URL): URL {
  if (input instanceof URL) {
    return input;
  }

  return new URL(typeof input === "string" ? input : input.url);
}

function requestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  if (init?.method) {
    return init.method.toUpperCase();
  }

  return typeof input === "string" || input instanceof URL
    ? "GET"
    : input.method.toUpperCase();
}

function clearGithubEnv(): void {
  for (const key of GITHUB_ENV_KEYS) {
    delete process.env[key];
  }
}

function restoreGithubEnv(): void {
  for (const key of GITHUB_ENV_KEYS) {
    const previous = ORIGINAL_GITHUB_ENV[key];

    if (previous === undefined) {
      delete process.env[key];
      continue;
    }
    process.env[key] = previous;
  }
}
