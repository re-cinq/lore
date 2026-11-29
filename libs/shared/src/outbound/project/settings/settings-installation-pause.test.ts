import { describe, it, expect } from "vitest";
import { PgSettings } from "./settings-pg.js";
import type { PgPool } from "../../memory-store.js";

function capturingPool(capture: string[]): PgPool {
  return {
    query: async <T>(text: string): Promise<{ rows: T[] }> => {
      capture.push(text);

      return { rows: [] };
    },
  };
}

describe("PgSettings onboarded repos under a paused installation (FR-584)", () => {
  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-584" })(
    "lists only repos whose owner has no suspended installation",
    async () => {
      const capture: string[] = [];
      const store = new PgSettings(capturingPool(capture));

      await store.onboardedRepos();
      await store.onboardedRepoSettings();
      await store.activeRepos();

      expect(
        capture.map(
          (sql) =>
            /lore\.github_installations/.test(sql) &&
            sql.includes("suspended_at IS NULL"),
        ),
      ).toEqual([true, true, true]);
    },
  );

  it("keeps allRepos, which context reads use, free of the installation filter", async () => {
    const capture: string[] = [];

    await new PgSettings(capturingPool(capture)).allRepos();

    expect(capture[0]).not.toContain("github_installations");
  });
});
