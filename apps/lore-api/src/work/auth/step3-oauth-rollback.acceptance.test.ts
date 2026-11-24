import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { runUpgradeCheck } from "./upgrade-check.js";

const COMPLETE_STEP3_ENV: Record<string, string> = {
  GITHUB_APP_ID: "12345",
  GITHUB_APP_PRIVATE_KEY: "not-needed-when-oauth-missing",
  GITHUB_APP_INSTALLATION_ID: "42",
  GITHUB_APP_CLIENT_ID: "Iv1.app-client",
  GITHUB_APP_CLIENT_SECRET: "app-client-secret",
  LORE_USER_TOKEN_ENCRYPTION_KEY: "0123456789abcdef".repeat(4),
  GITHUB_APP_WEBHOOK_SECRET: "app-webhook-secret",
  GITHUB_OAUTH_CLIENT_ID: "oauth-client-id",
  GITHUB_OAUTH_CLIENT_SECRET: "oauth-client-secret",
  GITHUB_ORG: "acme",
};

describe("Step 3 release keeps the OAuth App for rollback (FR-147, FR-148)", () => {
  it("keeps secrets.githubOAuth beside secrets.githubApp in deploy/install/values.yaml and wires GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET on lore-api beside the Step 3 App client", () => {
    const repoRoot = findRepoRoot(import.meta.url);
    const values = parseInstallValues(repoRoot);
    const secretsTemplate = readRepoFile(
      repoRoot,
      "deploy/install/templates/secrets.yaml",
    );
    const deploymentTemplate = readRepoFile(
      repoRoot,
      "deploy/chart/charts/lore-api-helm/templates/deployment.yaml",
    );

    expect({
      appClientKeys: sortedKeys(values.secrets.githubApp).filter((key) =>
        key.startsWith("client"),
      ),
      oauthClientKeys: sortedKeys(values.secrets.githubOAuth),
      apiChartOAuthSecret:
        values["lore-platform"]["lore-api"].githubOAuthSecret.name,
      installSecretWiresOAuth:
        secretsTemplate.includes("lore-github-oauth") &&
        secretsTemplate.includes("githubOAuth"),
      deploymentWiresBothClients: [
        "GITHUB_APP_CLIENT_ID",
        "GITHUB_APP_CLIENT_SECRET",
        "GITHUB_OAUTH_CLIENT_ID",
        "GITHUB_OAUTH_CLIENT_SECRET",
      ].every((name) =>
        new RegExp(`-\\s+name:\\s+${name}\\b`).test(deploymentTemplate),
      ),
    }).toEqual({
      appClientKeys: ["clientId", "clientSecret"],
      oauthClientKeys: ["clientId", "clientSecret"],
      apiChartOAuthSecret: "lore-github-oauth",
      installSecretWiresOAuth: true,
      deploymentWiresBothClients: true,
    });
  });

  it("keeps secrets.githubOAuth in deploy/install/values.yaml and requires GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET in runUpgradeCheck so an older release rolled back to finds them", async () => {
    const repoRoot = findRepoRoot(import.meta.url);
    const values = parseInstallValues(repoRoot);
    let githubCalls = 0;
    const countingFetch: typeof fetch = async () => {
      githubCalls += 1;

      return new Response("{}");
    };
    const withoutId = await runUpgradeCheck({
      env: omitKey(COMPLETE_STEP3_ENV, "GITHUB_OAUTH_CLIENT_ID"),
      fetch: countingFetch,
    });
    const withoutSecret = await runUpgradeCheck({
      env: omitKey(COMPLETE_STEP3_ENV, "GITHUB_OAUTH_CLIENT_SECRET"),
      fetch: countingFetch,
    });

    expect({
      oauthValueKeys: sortedKeys(values.secrets.githubOAuth),
      missingIdProblem: withoutId.problems.some((problem) =>
        problem.includes("GITHUB_OAUTH_CLIENT_ID"),
      ),
      missingSecretProblem: withoutSecret.problems.some((problem) =>
        problem.includes("GITHUB_OAUTH_CLIENT_SECRET"),
      ),
      githubCalls,
    }).toEqual({
      oauthValueKeys: ["clientId", "clientSecret"],
      missingIdProblem: true,
      missingSecretProblem: true,
      githubCalls: 0,
    });
  });

  it("documents in docs/install/README.md that lore-api is stopped while the Step 3 upgrade cleanup runs, as the rollback section already does", () => {
    const repoRoot = findRepoRoot(import.meta.url);
    const guide = readRepoFile(repoRoot, "docs/install/README.md");
    const rollbackSection = extractSection(guide, /^##\s+.*\broll\s*back\b/im);
    const upgradeSection = extractSection(guide, /^##\s+.*\bupgrade\b/im);

    expect({
      rollbackMentionsStop: mentionsLoreApiStopped(rollbackSection),
      upgradeSectionPresent: upgradeSection.length > 0,
      upgradeMentionsStop: mentionsLoreApiStopped(upgradeSection),
      upgradeMentionsCleanup: /\bcleanup\b/i.test(upgradeSection),
    }).toEqual({
      rollbackMentionsStop: true,
      upgradeSectionPresent: true,
      upgradeMentionsStop: true,
      upgradeMentionsCleanup: true,
    });
  });
});

interface InstallValues {
  secrets: {
    githubApp: Record<string, unknown>;
    githubOAuth: Record<string, unknown>;
  };
  "lore-platform": {
    "lore-api": {
      githubOAuthSecret: {
        name: string;
      };
    };
  };
}

function parseInstallValues(repoRoot: string): InstallValues {
  return parse(
    readRepoFile(repoRoot, "deploy/install/values.yaml"),
  ) as InstallValues;
}

function sortedKeys(record: Record<string, unknown>): string[] {
  return Object.keys(record).sort();
}

function omitKey(
  env: Record<string, string>,
  omitted: string,
): Record<string, string | undefined> {
  return { ...env, [omitted]: undefined };
}

function extractSection(markdown: string, headingPattern: RegExp): string {
  const match = headingPattern.exec(markdown);

  if (!match) {
    return "";
  }
  const rest = markdown.slice(match.index);
  const nextHeading = /\n##\s+/.exec(rest.slice(match[0].length));

  return nextHeading
    ? rest.slice(0, match[0].length + nextHeading.index)
    : rest;
}

function mentionsLoreApiStopped(section: string): boolean {
  const mentionsApi = /lore-api/i.test(section);
  const mentionsStop = /\bstop(?:s|ped)?\b|\bscales?\b[\s\S]*\bto zero\b/i.test(
    section,
  );

  return mentionsApi && mentionsStop;
}

function readRepoFile(repoRoot: string, relativePath: string): string {
  const fullPath = path.join(repoRoot, relativePath);

  enforceTrue(
    existsSync(fullPath),
    Error,
    `step3-oauth-rollback: expected file is missing — ${fullPath}`,
  );

  return readFileSync(fullPath, "utf8");
}

function findRepoRoot(startUrl: string): string {
  let dir = path.dirname(fileURLToPath(startUrl));

  for (;;) {
    if (
      existsSync(path.join(dir, "infra")) &&
      existsSync(path.join(dir, ".github"))
    ) {
      return dir;
    }
    const parent = path.dirname(dir);

    enforceTrue(
      parent !== dir,
      Error,
      "repo root containing both infra/ and .github/ was not found above the test file",
    );
    dir = parent;
  }
}
