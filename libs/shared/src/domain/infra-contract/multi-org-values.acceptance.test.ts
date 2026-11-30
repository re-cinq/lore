import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { enforceTrue } from "../../lib/enforce.js";

const INSTALL_EXAMPLE_FILES = [
  "deploy/install/values.aks.example.yaml",
  "deploy/install/values.gke.example.yaml",
  "deploy/install/values.local.example.yaml",
  "deploy/install/values.minimal.example.yaml",
] as const;

describe("Multi-org GITHUB_ORGS install values and optional installation id in Helm charts (FR-589)", () => {
  it("marks GITHUB_APP_INSTALLATION_ID secretKeyRef optional in lore-api-helm and stations-helm templates", () => {
    const repoRoot = findRepoRoot(import.meta.url);
    const deployment = readRepoFile(
      repoRoot,
      "deploy/chart/charts/lore-api-helm/templates/deployment.yaml",
    );
    const stationsEnv = readRepoFile(
      repoRoot,
      "deploy/chart/charts/stations-helm/templates/_env.tpl",
    );
    const deploymentBlock = extractEnvBlock(
      deployment,
      "GITHUB_APP_INSTALLATION_ID",
    );
    const stationsBlock = extractEnvBlock(
      stationsEnv,
      "GITHUB_APP_INSTALLATION_ID",
    );

    expect({
      loreApiHasSecretKeyRef: deploymentBlock.includes("secretKeyRef"),
      loreApiOptional: /\boptional:\s*true\b/.test(deploymentBlock),
      stationsHasSecretKeyRef: stationsBlock.includes("secretKeyRef"),
      stationsOptional: /\boptional:\s*true\b/.test(stationsBlock),
    }).toEqual({
      loreApiHasSecretKeyRef: true,
      loreApiOptional: true,
      stationsHasSecretKeyRef: true,
      stationsOptional: true,
    });
  });

  it("writes installation-id to the install's GitHub App Secrets only when secrets.githubApp.installationId is set, keeping app-id and private-key the required pair", () => {
    const repoRoot = findRepoRoot(import.meta.url);
    const secrets = readRepoFile(
      repoRoot,
      "deploy/install/templates/secrets.yaml",
    );
    const groupSecret = readRepoFile(
      repoRoot,
      "deploy/install/templates/_helpers.tpl",
    );

    expect({
      requiredPair: secrets.includes(
        '{{- $githubApp := dict "app-id" $s.githubApp.appId "private-key" $s.githubApp.privateKey }}',
      ),
      installationIdOnlyWhenSet:
        /\{\{- if \$s\.githubApp\.installationId \}\}\s*\{\{- \$_ := set \$githubApp "installation-id" \$s\.githubApp\.installationId \}\}\s*\{\{- end \}\}/.test(
          secrets,
        ),
      bothSecretsTakeThatMap:
        secrets.includes(
          '"name" "github-app-credentials" "kind" "required" "offline" $offline "setting" "secrets.githubApp" "inputs" $githubAppSignIn',
        ) &&
        secrets.includes(
          '"kind" "required" "offline" $offline "setting" "secrets.githubApp" "inputs" $githubApp "data" $githubApp',
        ),
      aPartlySetGroupStillFails: groupSecret.includes(
        '{{- fail (printf "%s is set only in part: %s are empty" .setting (join ", " (sortAlpha $missing))) -}}',
      ),
      readmeSaysWhenItIsNeeded: readRepoFile(
        repoRoot,
        "deploy/install/README.md",
      ).includes(
        "`installation-id` on an install for one organization (it may be left out when `global.github.orgs` is set",
      ),
    }).toEqual({
      requiredPair: true,
      installationIdOnlyWhenSet: true,
      bothSecretsTakeThatMap: true,
      aPartlySetGroupStillFails: true,
      readmeSaysWhenItIsNeeded: true,
    });
  });

  it("tells an install for several organizations in docs/github-setup.md to make the App installable on any account, install it on every listed organization and skip the installation id, keeping Only on this account for one organization", () => {
    const githubSetupDoc = readRepoFile(
      findRepoRoot(import.meta.url),
      "docs/github-setup.md",
    );

    expect({
      oneOrganizationStaysOnItsAccount: githubSetupDoc.includes(
        "For one organization: **Only on this account**.",
      ),
      severalNeedAnyAccount: githubSetupDoc.includes(
        "For several organizations (`global.github.orgs`): **Any account**",
      ),
      installedOnEveryListedOrganization: githubSetupDoc.includes(
        "install it on every organization you list in `global.github.orgs`",
      ),
      installationIdOnlyForOne: githubSetupDoc.includes(
        "Only an install for one organization needs it; with several organizations skip this step",
      ),
    }).toEqual({
      oneOrganizationStaysOnItsAccount: true,
      severalNeedAnyAccount: true,
      installedOnEveryListedOrganization: true,
      installationIdOnlyForOne: true,
    });
  });

  it("shows the organization list beside the main organization, under global.github, in install values examples and names GITHUB_ORGS as a comma-separated list in docs/github-setup.md", () => {
    const repoRoot = findRepoRoot(import.meta.url);
    const exampleCoverage = INSTALL_EXAMPLE_FILES.map((relativePath) => {
      const githubSection = extractGithubSection(
        readRepoFile(repoRoot, relativePath),
      );

      return {
        file: relativePath,
        hasMainOrganization: /^ {4}org: CHANGE-ME$/m.test(githubSection),
        hasOrganizationList: /^ {4}# orgs: \[/m.test(githubSection),
      };
    });
    const githubSetupDoc = readRepoFile(repoRoot, "docs/github-setup.md");

    expect({
      examples: exampleCoverage,
      docMentionsGithubOrgs: /\bGITHUB_ORGS\b/.test(githubSetupDoc),
      docMentionsCommaSeparated: /comma[- ]separated/i.test(githubSetupDoc),
      docNamesTheValue: githubSetupDoc.includes("`global.github.orgs`"),
    }).toEqual({
      examples: INSTALL_EXAMPLE_FILES.map((file) => ({
        file,
        hasMainOrganization: true,
        hasOrganizationList: true,
      })),
      docMentionsGithubOrgs: true,
      docMentionsCommaSeparated: true,
      docNamesTheValue: true,
    });
  });
});

function extractEnvBlock(templateText: string, envName: string): string {
  const matches = [
    ...templateText.matchAll(/^[ ]*-\s+name:\s+([A-Z0-9_]+)\b/gm),
  ];
  const index = matches.findIndex((match) => match[1] === envName);

  if (index < 0) {
    return "";
  }
  const start = matches[index].index ?? 0;
  const end = matches[index + 1]?.index ?? templateText.length;

  return templateText
    .slice(start, end)
    .replace(/\{\{-?\s*\/\*[\s\S]*?\*\/\s*-?\}\}/g, "");
}

function extractGithubSection(valuesText: string): string {
  const lines = valuesText.split("\n");
  const start = lines.indexOf("  github:");

  if (start < 0 || !lines.slice(0, start).includes("global:")) {
    return "";
  }
  const length = lines
    .slice(start + 1)
    .findIndex((line) => !line.startsWith("    "));

  return lines
    .slice(start + 1, length < 0 ? undefined : start + 1 + length)
    .join("\n");
}

function readRepoFile(repoRoot: string, relativePath: string): string {
  const fullPath = path.join(repoRoot, relativePath);

  enforceTrue(
    existsSync(fullPath),
    Error,
    `multi-org-values: expected file is missing — ${fullPath}`,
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
