import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { runUpgradeCheck } from "./upgrade-check.js";

describe("runUpgradeCheck", () => {
  it("names every unset required setting without calling GitHub", async () => {
    let calls = 0;
    const outcome = await runUpgradeCheck({
      env: { GITHUB_ORG: "acme" },
      fetch: async () => {
        calls += 1;

        return new Response("{}");
      },
    });
    const text = outcome.problems.join("\n");

    expect({
      calls,
      missingNamed: ["GITHUB_APP_CLIENT_ID", "GITHUB_APP_WEBHOOK_SECRET"].every(
        (n) => text.includes(n),
      ),
      orgNamed: text.includes("GITHUB_ORG"),
    }).toEqual({ calls: 0, missingNamed: true, orgNamed: false });
  });
});

describe("runUpgradeCheck refuses when GitHub does not give its answer", () => {
  const privateKeyPem = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;

  it("fails the upgrade when the request to GitHub rejects (network error or timeout)", async () => {
    const outcome = await runUpgradeCheck({
      env: fullEnv(privateKeyPem),
      fetch: async () => {
        throw new Error("connect ETIMEDOUT api.github.com");
      },
    });

    expect(outcome.problems.join("\n")).toMatch(/ETIMEDOUT/);
  });

  it("fails the upgrade when GitHub answers the installation lookup with a body that is not JSON", async () => {
    const outcome = await runUpgradeCheck({
      env: fullEnv(privateKeyPem),
      fetch: gitHub({
        installation: () => new Response("<html>bad gateway</html>"),
      }),
    });

    expect(outcome.problems).not.toEqual([]);
  });

  it("fails the upgrade when GitHub refuses to mint an installation token", async () => {
    const outcome = await runUpgradeCheck({
      env: fullEnv(privateKeyPem),
      fetch: gitHub({
        mint: () => json({ message: "Bad credentials" }, 401),
      }),
    });

    expect(outcome.problems.join("\n")).toMatch(/token.*401/);
  });

  it("fails the upgrade when minting answers without a token instead of probing members with none", async () => {
    const probeAuth: string[] = [];
    const outcome = await runUpgradeCheck({
      env: fullEnv(privateKeyPem),
      fetch: gitHub({
        mint: () => json({}),
        members: (auth) => {
          probeAuth.push(auth);

          return json([{ login: "someone" }]);
        },
      }),
    });

    expect({
      refused: outcome.problems.length > 0,
      probedWithoutToken: probeAuth.some((a) => /undefined/.test(a)),
    }).toEqual({ refused: true, probedWithoutToken: false });
  });

  it("fails the upgrade without calling GitHub when the App private key is not a key", async () => {
    let calls = 0;
    const outcome = await runUpgradeCheck({
      env: fullEnv("not-a-pem-key"),
      fetch: async () => {
        calls += 1;

        return json({});
      },
    });

    expect({ refused: outcome.problems.length > 0, calls }).toEqual({
      refused: true,
      calls: 0,
    });
  });
});

function fullEnv(privateKey: string): Record<string, string> {
  return {
    GITHUB_APP_ID: "12345",
    GITHUB_APP_PRIVATE_KEY: privateKey,
    GITHUB_APP_INSTALLATION_ID: "42",
    GITHUB_APP_CLIENT_ID: "Iv1.app-client",
    GITHUB_APP_CLIENT_SECRET: "app-client-secret",
    LORE_USER_TOKEN_ENCRYPTION_KEY: "0123456789abcdef".repeat(4),
    GITHUB_APP_WEBHOOK_SECRET: "app-webhook-secret",
    GITHUB_OAUTH_CLIENT_ID: "oauth-client",
    GITHUB_OAUTH_CLIENT_SECRET: "oauth-secret",
    GITHUB_ORG: "acme",
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function gitHub(answers: {
  installation?: () => Response;
  mint?: () => Response;
  members?: (authorization: string) => Response;
}): typeof fetch {
  const routes: Record<string, (authorization: string) => Response> = {
    "/app/installations/42":
      answers.installation ??
      (() =>
        json({
          account: { login: "acme" },
          permissions: { members: "read" },
        })),
    "/app/installations/42/access_tokens":
      answers.mint ?? (() => json({ token: "ghs_minted" })),
    "/orgs/acme/members": answers.members ?? (() => json([])),
  };

  return async (input, init) => {
    const answer = routes[requestPath(input)];
    const auth = new Headers(init?.headers).get("authorization") ?? "";

    return answer ? answer(auth) : json({ message: "Not Found" }, 404);
  };
}

function requestPath(input: Parameters<typeof fetch>[0]): string {
  const raw =
    typeof input === "string" || input instanceof URL ? input : input.url;

  return new URL(raw).pathname;
}
