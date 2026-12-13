import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { enforceTrue } from "../lib/enforce.js";
import { codeownersOf, ownedPaths, ownersOfPath } from "./codeowners.js";

describe("Repository CODEOWNERS sensitive-path coverage (T020)", () => {
  it("marks CODEOWNERS and recursive agent-instruction floor paths as owned when reading the repository CODEOWNERS", async () => {
    const repoRoot = findRepoRoot(import.meta.url);
    const codeowners = await codeownersOf({
      read: async (relativePath) => readRepoFile(repoRoot, relativePath),
    });
    const sensitivePaths = [
      "CODEOWNERS",
      "CLAUDE.md",
      "apps/web-ui/CLAUDE.md",
      "teams/platform/CLAUDE.md",
      "AGENTS.md",
      "scripts/onboarding-templates/AGENTS.md",
      "apps/web-ui/AGENTS.md",
      "GEMINI.md",
      "apps/web-ui/GEMINI.md",
      ".claude/settings.json",
      "apps/mcp-server/.claude/settings.json",
      ".gemini/settings.json",
      "apps/mcp-server/agent-skills/hooks/gemini/.gemini/settings.json",
    ];
    const botOwners = sensitivePaths.flatMap((filePath) =>
      ownersOfPath(filePath, codeowners).filter((owner) =>
        owner.endsWith("[bot]"),
      ),
    );
    const routinePath = "apps/lore-api/src/app/build-server.ts";

    expect(ownedPaths([...sensitivePaths, routinePath], codeowners)).toEqual(
      sensitivePaths,
    );
    expect(botOwners).toEqual([]);
  });
});

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);

const SENSITIVE_PATHS = [
  "CODEOWNERS",
  ".github/workflows/ci.yml",
  "CLAUDE.md",
  "apps/web-ui/CLAUDE.md",
  "AGENTS.md",
  "libs/shared/AGENTS.md",
  "GEMINI.md",
  "apps/stations/GEMINI.md",
  ".claude/settings.json",
  "apps/web-ui/.claude/hooks/pre-tool.sh",
  ".gemini/settings.json",
  "libs/shared/.gemini/rules.md",
  "teams/platform/team.yaml",
  "adrs/ADR-051-protected-branch-approver.md",
  "runbooks/station-consolidation-cutover.md",
  "mcp-server/index.ts",
  "scripts/lore-init.sh",
  "scripts/infra/seed-content.sh",
  "scripts/graphiti/ontology.yaml",
] as const;

const ROUTINE_PATHS = [
  "apps/lore-api/src/index.ts",
  "apps/stations/src/auto-merge/station.ts",
  "apps/web-ui/src/app/page.tsx",
  "libs/shared/src/domain/codeowners.ts",
  "libs/shared/src/domain/codeowners.test.ts",
  "specs/protected-branch-merge/spec.md",
] as const;

describe("Repository CODEOWNERS sensitive-path coverage", () => {
  it("owns CODEOWNERS, workflow files, root and nested agent-instruction paths, and escalate paths while leaving routine source and test paths unowned", async () => {
    const rows = await codeownersOf({
      read: async (relativePath) => readRepoFile(REPO_ROOT, relativePath),
    });

    const resolvedOwners = Object.fromEntries(
      [...SENSITIVE_PATHS, ...ROUTINE_PATHS].map((filePath) => [
        filePath,
        ownersOfPath(filePath, rows),
      ]),
    );
    const expectedOwners = Object.fromEntries([
      ...SENSITIVE_PATHS.map((filePath) => [
        filePath,
        ["@re-cinq/engineering"],
      ]),
      ...ROUTINE_PATHS.map((filePath) => [filePath, []]),
    ]);

    expect({
      owned: ownedPaths([...SENSITIVE_PATHS, ...ROUTINE_PATHS], rows),
      ownersByPath: resolvedOwners,
    }).toEqual({
      owned: [...SENSITIVE_PATHS],
      ownersByPath: expectedOwners,
    });
  });
});

function readRepoFile(repoRoot: string, relativePath: string): string | null {
  const fullPath = path.join(repoRoot, relativePath);

  if (!existsSync(fullPath)) {
    return null;
  }

  return readFileSync(fullPath, "utf8");
}

function findRepoRoot(startUrl: string): string {
  let dir = path.dirname(fileURLToPath(startUrl));

  for (;;) {
    if (
      existsSync(path.join(dir, "CODEOWNERS")) &&
      existsSync(path.join(dir, ".github"))
    ) {
      return dir;
    }

    const parent = path.dirname(dir);

    enforceTrue(
      parent !== dir,
      Error,
      "repo root containing both CODEOWNERS and .github/ was not found above the test file",
    );
    dir = parent;
  }
}
