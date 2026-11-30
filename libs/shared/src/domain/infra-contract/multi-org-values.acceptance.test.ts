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

  it("documents GITHUB_ORGS beside GITHUB_ORG as a comma-separated list in install values examples and docs/github-setup.md", () => {
    const repoRoot = findRepoRoot(import.meta.url);
    const exampleCoverage = INSTALL_EXAMPLE_FILES.map((relativePath) => {
      const valuesText = readRepoFile(repoRoot, relativePath);
      const loreApiSection = extractLoreApiSection(valuesText);

      return {
        file: relativePath,
        hasGithubOrg: /\bGITHUB_ORG\b/.test(loreApiSection),
        hasGithubOrgs: /\bGITHUB_ORGS\b/.test(loreApiSection),
      };
    });
    const githubSetupDoc = readRepoFile(repoRoot, "docs/github-setup.md");

    expect({
      examples: exampleCoverage,
      docMentionsGithubOrgs: /\bGITHUB_ORGS\b/.test(githubSetupDoc),
      docMentionsCommaSeparated: /comma[- ]separated/i.test(githubSetupDoc),
    }).toEqual({
      examples: INSTALL_EXAMPLE_FILES.map((file) => ({
        file,
        hasGithubOrg: true,
        hasGithubOrgs: true,
      })),
      docMentionsGithubOrgs: true,
      docMentionsCommaSeparated: true,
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

function extractLoreApiSection(valuesText: string): string {
  const start = valuesText.indexOf("  lore-api:");
  const end = valuesText.indexOf("  lore-ui:");

  if (start < 0) {
    return "";
  }

  return end > start ? valuesText.slice(start, end) : valuesText.slice(start);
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
