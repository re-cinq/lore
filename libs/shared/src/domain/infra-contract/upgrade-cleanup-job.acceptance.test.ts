import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { enforceTrue } from "../../lib/enforce.js";

describe("Step 3 Helm upgrade cleanup job and Deployment gating (FR-332, FR-335)", () => {
  it("defines a pre-upgrade cleanup Job in lore-api-helm that runs after upgrade-check with RBAC to scale lore-api to zero and read pods before the incoming Deployment rolls out", () => {
    const repoRoot = findRepoRoot(import.meta.url);
    const cleanupJobPath = path.join(
      repoRoot,
      "deploy/chart/charts/lore-api-helm/templates/upgrade-cleanup-job.yaml",
    );

    enforceTrue(
      existsSync(cleanupJobPath),
      Error,
      `upgrade-cleanup-job: expected Helm template is missing — ${cleanupJobPath}`,
    );

    const cleanupJobText = readFileSync(cleanupJobPath, "utf8");
    const checkJobText = readTemplate(
      repoRoot,
      "deploy/chart/charts/lore-api-helm/templates/upgrade-check-job.yaml",
    );
    const deploymentText = readTemplate(
      repoRoot,
      "deploy/chart/charts/lore-api-helm/templates/deployment.yaml",
    );
    const chartTemplatesText = readAllChartTemplates(
      path.join(repoRoot, "deploy/chart/charts/lore-api-helm/templates"),
    );
    const cleanupWeight = hookWeightOf(cleanupJobText);
    const checkWeight = hookWeightOf(checkJobText);

    expect({
      isJob: /^kind:\s*Job\b/m.test(cleanupJobText),
      isPreUpgradeHook:
        /["']?helm\.sh\/hook["']?:\s*["']?[^"'\n]*pre-upgrade/.test(
          cleanupJobText,
        ),
      runsAfterUpgradeCheck: cleanupWeight > checkWeight,
      mountsServiceAccountToken:
        !/\bautomountServiceAccountToken:\s*false\b/.test(cleanupJobText),
      usesLoreImage: cleanupJobText.includes('include "lore.image"'),
      runsUpgradeCleanup: cleanupJobText.includes("upgrade-cleanup"),
      wiresDbPassword: /-\s+name:\s+LORE_DB_PASSWORD\b/.test(cleanupJobText),
      templatesValuesEnv: rendersPlainEnv(repoRoot, cleanupJobText),
      hasDeploymentScaleRbac: hasRbacForDeploymentsAndPods(chartTemplatesText),
      deploymentHasHook: /helm\.sh\/hook/.test(deploymentText),
    }).toEqual({
      isJob: true,
      isPreUpgradeHook: true,
      runsAfterUpgradeCheck: true,
      mountsServiceAccountToken: true,
      usesLoreImage: true,
      runsUpgradeCleanup: true,
      wiresDbPassword: true,
      templatesValuesEnv: true,
      hasDeploymentScaleRbac: true,
      deploymentHasHook: false,
    });
  });
});

function hasRbacForDeploymentsAndPods(templatesText: string): boolean {
  const hasRole = /^kind:\s*Role\b/m.test(templatesText);
  const hasRoleBinding = /^kind:\s*RoleBinding\b/m.test(templatesText);
  const grantsDeploymentsScale =
    /\bdeployments(?:\/scale)?\b/.test(templatesText) &&
    /\b(?:patch|update)\b/.test(templatesText);
  const grantsPodsRead =
    /\bpods\b/.test(templatesText) && /\b(?:get|list)\b/.test(templatesText);

  return hasRole && hasRoleBinding && grantsDeploymentsScale && grantsPodsRead;
}

function hookWeightOf(templateText: string): number {
  const match = /["']?helm\.sh\/hook-weight["']?:\s*["']?(-?\d+)["']?/.exec(
    templateText,
  );

  return match ? Number(match[1]) : 0;
}

function readAllChartTemplates(templatesDir: string): string {
  return readdirSync(templatesDir)
    .filter((entry) => entry.endsWith(".yaml") || entry.endsWith(".yml"))
    .map((entry) => readFileSync(path.join(templatesDir, entry), "utf8"))
    .join("\n---\n");
}

function readTemplate(repoRoot: string, relativePath: string): string {
  const fullPath = path.join(repoRoot, relativePath);

  enforceTrue(
    existsSync(fullPath),
    Error,
    `upgrade-cleanup-job: expected Helm template is missing — ${fullPath}`,
  );

  return readFileSync(fullPath, "utf8");
}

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
