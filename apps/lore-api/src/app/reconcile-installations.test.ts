import { describe, expect, it } from "vitest";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import { reconcileInstallations } from "./reconcile-installations.js";

const listed = (
  id: number,
  login: string,
  suspended: string | null = null,
) => ({
  id,
  account: { login, type: "Organization" },
  repository_selection: "all",
  suspended_at: suspended,
});

describe("reconcileInstallations", () => {
  it("records allowlisted installations, ignores outsiders, drops absent ones and counts the active", async () => {
    const store = new InMemoryGithubInstallations(
      () => new Date("2026-11-20T10:00:00.000Z"),
    );

    await store.upsert({
      installationId: "9",
      accountLogin: "stale",
      accountType: "Organization",
      repositorySelection: "all",
      suspendedAt: null,
    });

    const active = await reconcileInstallations(
      [
        listed(1, "Acme", "2026-11-20T12:00:00.000Z"),
        listed(2, "Beta"),
        listed(3, "outsider"),
      ],
      ["acme", "beta"],
      store,
    );

    expect((await store.list()).map((r) => r.installationId)).toEqual([
      "1",
      "2",
    ]);
    expect(active).toBe(1);
  });
});
