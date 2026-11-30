import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlatformGitHub } from "./platform-github.js";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_KEY = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();

const APP_ENV: NodeJS.ProcessEnv = {
  GITHUB_APP_ID: "12345",
  GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY,
  GITHUB_APP_INSTALLATION_ID: "99999999",
};

const REQUIRED_DETAILS =
  /(?=.*re-cinq\/lore)(?=.*GITHUB_APP_ID)(?=.*GITHUB_APP_PRIVATE_KEY)(?=.*GITHUB_APP_INSTALLATION_ID)/s;

describe("PlatformGitHub empty installation token refusal", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("fails at mint, naming the repo and GitHub App variables, when GitHub returns an empty installation token", async () => {
    const mintedInstallations = stubTokenMintFetch([{ token: "" }]);
    const github = new PlatformGitHub(APP_ENV);

    await expect(
      github.getInstallationToken("re-cinq/lore", {
        contents: "read",
        metadata: "read",
      }),
    ).rejects.toThrow(REQUIRED_DETAILS);
    expect(mintedInstallations).toEqual(["99999999"]);
  });

  it("fails at mint, naming the repo and GitHub App variables, when GitHub returns a whitespace-only or missing installation token", async () => {
    const mintedInstallations = stubTokenMintFetch([{ token: "   " }, {}]);
    const github = new PlatformGitHub(APP_ENV);

    await expect(
      github.getInstallationToken("re-cinq/lore", {
        contents: "read",
        metadata: "read",
      }),
    ).rejects.toThrow(REQUIRED_DETAILS);
    await expect(
      github.getInstallationToken("re-cinq/lore", {
        contents: "read",
        metadata: "read",
      }),
    ).rejects.toThrow(REQUIRED_DETAILS);
    expect(mintedInstallations).toEqual(["99999999", "99999999"]);
  });

  it("fails at mint, naming the default installation and GitHub App variables, when no repo is given and GitHub returns an empty token", async () => {
    const mintedInstallations = stubTokenMintFetch([{ token: "" }]);
    const github = new PlatformGitHub(APP_ENV);

    await expect(github.getInstallationToken()).rejects.toThrow(
      /(?=.*the default installation)(?=.*GITHUB_APP_ID)(?=.*GITHUB_APP_PRIVATE_KEY)(?=.*GITHUB_APP_INSTALLATION_ID)/s,
    );
    expect(mintedInstallations).toEqual(["99999999"]);
  });

  it.each([
    [
      422,
      "There is at least one repository that does not exist or is not accessible to the parent installation.",
    ],
    [500, "Internal Server Error"],
  ])(
    "refuses to hand out a token when GitHub answers the mint with %i",
    async (status, message) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => jsonResponse(status, { message })),
      );
      const github = new PlatformGitHub(APP_ENV);

      await expect(
        github.getInstallationToken("re-cinq/other-repo", {
          contents: "write",
        }),
      ).rejects.toMatchObject({ status });
    },
  );
});

function stubTokenMintFetch(payloads: Array<{ token?: string }>): string[] {
  const mintedInstallations: string[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const method = requestMethod(input, init);
      const match = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
        url.pathname,
      );

      if (method !== "POST" || !match) {
        return jsonResponse(404, {
          message: `Unhandled ${method} ${url.pathname}`,
        });
      }
      mintedInstallations.push(match[1]);
      const payload = payloads.shift() ?? { token: "" };

      return jsonResponse(201, {
        ...payload,
        expires_at: "2099-01-01T00:00:00Z",
      });
    }),
  );

  return mintedInstallations;
}

function requestMethod(
  input: string | URL | Request,
  init?: RequestInit,
): string {
  if (init?.method) {
    return init.method.toUpperCase();
  }

  return typeof input === "string" || input instanceof URL
    ? "GET"
    : input.method.toUpperCase();
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
