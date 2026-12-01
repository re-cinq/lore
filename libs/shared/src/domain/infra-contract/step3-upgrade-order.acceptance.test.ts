import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { enforceTrue } from "../../lib/enforce.js";

const REQUIRED_DEPLOYMENT_SECRETS = [
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_INSTALLATION_ID",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "LORE_USER_TOKEN_ENCRYPTION_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
  "GITHUB_OAUTH_CLIENT_ID",
  "GITHUB_OAUTH_CLIENT_SECRET",
] as const;

describe("Step 3 Helm upgrade gating and Deployment secret wiring (FR-145, FR-387, FR-064)", () => {
  it("wires every Step 3 secret including GITHUB_APP_WEBHOOK_SECRET into the lore-api Deployment without a hook, and keeps upgrade-check-job as a pre-upgrade hook before weight 0 that may only get named Secrets and remove its own binding, so a check failure leaves the outgoing lore-api serving and touches no DB", () => {
    const repoRoot = findRepoRoot(import.meta.url);
    const deploymentText = readTemplate(
      repoRoot,
      "deploy/chart/charts/lore-api-helm/templates/deployment.yaml",
    );
    const checkJobText = readTemplate(
      repoRoot,
      "deploy/chart/charts/lore-api-helm/templates/upgrade-check-job.yaml",
    );
    const deploymentSecretEnvs = REQUIRED_DEPLOYMENT_SECRETS.filter((name) =>
      new RegExp(`-\\s+name:\\s+${name}\\b`).test(deploymentText),
    );
    const hookWeights = [
      ...checkJobText.matchAll(
        /["']?helm\.sh\/hook-weight["']?:\s*["']?(-?\d+)["']?/g,
      ),
    ].map((match) => Number(match[1]));
    const rules = checkJobText.match(/^\s*verbs:.*$/gm) ?? [];

    expect({
      deploymentSecretEnvs,
      deploymentHasHook: /helm\.sh\/hook/.test(deploymentText),
      checkIsPreUpgradeHook:
        /["']?helm\.sh\/hook["']?:\s*["']?[^"'\n]*pre-upgrade/.test(
          checkJobText,
        ),
      checkRunsBeforeWeightZero:
        hookWeights.length > 0 && hookWeights.every((weight) => weight < 0),
      checkDoesNotRetry: /\bbackoffLimit:\s*0\b/.test(checkJobText),
      checkRunsAsItsOwnAccount:
        /\bserviceAccountName:\s*lore-api-upgrade-check\s*$/m.test(
          checkJobText,
        ),
      checkMayOnlyGetNamedSecrets:
        rules.map((rule) => rule.trim()).join("|") ===
          'verbs: ["get"]|verbs: ["delete"]' &&
        /resources:\s*\["rolebindings"\]\s*\n\s*resourceNames:\s*\["lore-api-upgrade-check"\]/.test(
          checkJobText,
        ) &&
        /resources:\s*\["secrets"\]\s*\n\s*resourceNames:/.test(checkJobText),
      checkHasNoDbPassword: !/LORE_DB_PASSWORD|PGPASSWORD/.test(checkJobText),
    }).toEqual({
      deploymentSecretEnvs: [...REQUIRED_DEPLOYMENT_SECRETS],
      deploymentHasHook: false,
      checkIsPreUpgradeHook: true,
      checkRunsBeforeWeightZero: true,
      checkDoesNotRetry: true,
      checkRunsAsItsOwnAccount: true,
      checkMayOnlyGetNamedSecrets: true,
      checkHasNoDbPassword: true,
    });
  });
});

function readTemplate(repoRoot: string, relativePath: string): string {
  const fullPath = path.join(repoRoot, relativePath);

  enforceTrue(
    existsSync(fullPath),
    Error,
    `step3-upgrade-order: expected Helm template is missing — ${fullPath}`,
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
