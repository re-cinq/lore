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
