import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { enforceTrue } from "../../lib/enforce.js";

const REQUIRED_SECRET_ENVS = [
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_INSTALLATION_ID",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "LORE_USER_TOKEN_ENCRYPTION_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
] as const;

describe("Pre-upgrade Helm validation job (FR-143, FR-473, FR-474)", () => {
  it("defines a pre-upgrade Job in lore-api-helm that runs upgrade-check-cli with optional secretKeyRefs for every required Secret and .Values.env", () => {
    const repoRoot = findRepoRoot(import.meta.url);
    const jobPath = path.join(
      repoRoot,
      "deploy/chart/charts/lore-api-helm/templates/upgrade-check-job.yaml",
    );

    enforceTrue(
      existsSync(jobPath),
      Error,
      `upgrade-check-job: expected Helm template is missing — ${jobPath}`,
    );

    const templateText = readFileSync(jobPath, "utf8");
    const secretBlocks = extractSecretEnvBlocks(templateText);
    const wiredSecretEnvs = REQUIRED_SECRET_ENVS.filter((name) =>
      secretBlocks.has(name),
    );
    const nonOptionalRefs = [...secretBlocks.entries()]
      .filter(([, block]) => !/\boptional:\s*true\b/.test(block))
      .map(([name]) => name);
    const appWebhookBlock = secretBlocks.get("GITHUB_APP_WEBHOOK_SECRET") ?? "";
    const appWebhookApartFromRepoSecret =
      appWebhookBlock.includes("secretKeyRef") &&
      !appWebhookBlock.includes("lore-webhook-secret") &&
      !appWebhookBlock.includes(".Values.webhookSecret");

    expect({
      isJob: /^kind:\s*Job\b/m.test(templateText),
      hasPreUpgradeHook:
        /["']?helm\.sh\/hook["']?:\s*["']?[^"'\n]*pre-upgrade/.test(
          templateText,
        ),
      usesLoreImage: templateText.includes('include "lore.image"'),
      runsUpgradeCheckCli: templateText.includes("upgrade-check-cli"),
      templatesValuesEnv: rendersPlainEnv(repoRoot, templateText),
      wiredSecretEnvs,
      nonOptionalRefs,
      appWebhookApartFromRepoSecret,
    }).toEqual({
      isJob: true,
      hasPreUpgradeHook: true,
      usesLoreImage: true,
      runsUpgradeCheckCli: true,
      templatesValuesEnv: true,
      wiredSecretEnvs: [...REQUIRED_SECRET_ENVS],
      nonOptionalRefs: [],
      appWebhookApartFromRepoSecret: true,
    });
  });
  it("passes GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET to the pre-upgrade check Job only where githubOAuthSecret.name is set, and writes lore-github-oauth only where secrets.githubOAuth is set", () => {
    const repoRoot = findRepoRoot(import.meta.url);
    const jobText = readFileSync(
      path.join(
        repoRoot,
        "deploy/chart/charts/lore-api-helm/templates/upgrade-check-job.yaml",
      ),
      "utf8",
    );
    const secretsText = readFileSync(
      path.join(repoRoot, "deploy/install/templates/secrets.yaml"),
      "utf8",
    );
    const guardedJobBlock =
      /\{\{- if \.Values\.githubOAuthSecret\.name \}\}([\s\S]*?)\{\{- end \}\}/.exec(
        jobText,
      )?.[1] ?? "";
    const jobOutsideGuard = jobText.replace(guardedJobBlock, "");
    const guardedSecretBlock =
      /\{\{- if or \$s\.githubOAuth\.clientId \$s\.githubOAuth\.clientSecret \}\}([\s\S]*?)\{\{- end \}\}/.exec(
        secretsText,
      )?.[1] ?? "";

    expect({
      guardedJobEnvs: [
        "GITHUB_OAUTH_CLIENT_ID",
        "GITHUB_OAUTH_CLIENT_SECRET",
      ].filter((name) =>
        new RegExp(`-\\s+name:\\s+${name}\\b`).test(guardedJobBlock),
      ),
      namedOutsideTheGuard: /GITHUB_OAUTH_CLIENT/.test(jobOutsideGuard),
      fallbackSecretName: jobText.includes("github-oauth-credentials"),
      secretWrittenInsideGuard: guardedSecretBlock.includes(
        '"name" "lore-github-oauth"',
      ),
      secretWrittenOutsideGuard: secretsText
        .replace(guardedSecretBlock, "")
        .includes('"name" "lore-github-oauth"'),
    }).toEqual({
      guardedJobEnvs: ["GITHUB_OAUTH_CLIENT_ID", "GITHUB_OAUTH_CLIENT_SECRET"],
      namedOutsideTheGuard: false,
      fallbackSecretName: false,
      secretWrittenInsideGuard: true,
      secretWrittenOutsideGuard: false,
    });
  });

  it("gives the pre-upgrade check Job a deadline of 240 seconds, under Helm's 300 seconds for a hook, and no retry", () => {
    const templateText = readFileSync(
      path.join(
        findRepoRoot(import.meta.url),
        "deploy/chart/charts/lore-api-helm/templates/upgrade-check-job.yaml",
      ),
      "utf8",
    );
    const deadline = Number(
      /^ {2}activeDeadlineSeconds: (\d+)$/m.exec(templateText)?.[1],
    );

    expect({
      deadline,
      underHelmsHookTimeout: deadline < 300,
      neverRetried: /^ {2}backoffLimit: 0$/m.test(templateText),
    }).toEqual({
      deadline: 240,
      underHelmsHookTimeout: true,
      neverRetried: true,
    });
  });
});

function rendersPlainEnv(repoRoot: string, templateText: string): boolean {
  const sharedTemplates = readFileSync(
    path.join(
      repoRoot,
      "deploy/chart/charts/lore-api-helm/templates/_lore.tpl",
    ),
    "utf8",
  );

  return (
    templateText.includes('include "lore.plainEnv" (list "lore-api" .)') &&
    /define "lore\.plainEnv"[\s\S]*\$root\.Values\.env[\s\S]*range \$key, \$val := \$env/.test(
      sharedTemplates,
    )
  );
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

function extractSecretEnvBlocks(templateText: string): Map<string, string> {
  const blocks = new Map<string, string>();
  const matches = [
    ...templateText.matchAll(/^[ ]*-\s+name:\s+([A-Z0-9_]+)\b/gm),
  ];

  for (let index = 0; index < matches.length; index += 1) {
    const current = matches[index];
    const next = matches[index + 1];
    const start = current.index ?? 0;
    const end = next?.index ?? templateText.length;
    const slice = templateText.slice(start, end);

    if (slice.includes("secretKeyRef")) {
      blocks.set(current[1], slice);
    }
  }

  return blocks;
}
