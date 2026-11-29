import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { describe, it, expect } from "vitest";
import type { GithubInstallation } from "@re-cinq/lore-shared/models/github-installation.js";
import { enforceInstallationActive } from "./enforce-installation-active.js";

function installation(login: string, suspendedAt: Date | null) {
  return { accountLogin: login, suspendedAt } as GithubInstallation;
}

function outcome(rows: GithubInstallation[], repo: string) {
  return enforceInstallationActive(
    {
      findByAccount: async (login) =>
        rows.find((r) => r.accountLogin === login) ?? null,
      list: async () => rows,
    },
    repo,
  ).then(
    () => "allowed",
    () => "refused",
  );
}

describe("enforceInstallationActive (FR-584)", () => {
  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-584" })(
    "refuses a suspended or uninstalled owner, allows an active one, and allows everything when no installation is recorded",
    async () => {
      const rows = [
        installation("active", null),
        installation("suspended", new Date("2026-08-01T00:00:00Z")),
      ];

      expect({
        active: await outcome(rows, "active/a"),
        suspended: await outcome(rows, "suspended/a"),
        uninstalled: await outcome(rows, "gone/a"),
        noApp: await outcome([], "any/a"),
      }).toEqual({
        active: "allowed",
        suspended: "refused",
        uninstalled: "refused",
        noApp: "allowed",
      });
    },
  );
});

describe("enforceInstallationActive when the installations store fails (FR-584)", () => {
  function failing(failOn: "findByAccount" | "list") {
    return {
      findByAccount: async (login: string) => {
        enforceTrue(failOn !== "findByAccount", Error, "connection terminated");

        return login === "known"
          ? installation("known", new Date("2026-08-01T00:00:00Z"))
          : null;
      },
      list: async () => {
        enforceTrue(failOn !== "list", Error, "statement timeout");

        return [];
      },
    };
  }

  it("refuses rather than lets the start through when the owner's lookup or the installation list errors", async () => {
    const settle = (p: Promise<void>) =>
      p.then(
        () => "allowed",
        () => "refused",
      );

    expect({
      lookupFails: await settle(
        enforceInstallationActive(failing("findByAccount"), "any/a"),
      ),
      listFails: await settle(
        enforceInstallationActive(failing("list"), "gone/a"),
      ),
    }).toEqual({ lookupFails: "refused", listFails: "refused" });
  });
});
