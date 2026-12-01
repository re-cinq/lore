import { describe, it, expect, vi } from "vitest";
import { getBranchRule } from "./platform-github-branch-rule.js";
import { Octokit } from "octokit";

async function requiresUpToDate(rules: unknown[], classic: unknown) {
  const ok = new Octokit();

  vi.spyOn(ok as any, "request").mockImplementation(async (route: unknown) => ({
    data:
      route === "GET /repos/{owner}/{repo}/rules/branches/{branch}"
        ? rules
        : classic,
  }));

  return (await getBranchRule(ok, "re-cinq/lore", "main")).requiresUpToDate;
}

const ruleset = (policy: "strict" | "loose") => [
  {
    type: "required_status_checks",
    parameters: {
      strict_required_status_checks_policy: policy === "strict",
      required_status_checks: [{ context: "lint" }],
    },
  },
];

describe("Branch rule up-to-date requirement", () => {
  it("marks requiresUpToDate when a ruleset or classic protection requires branches to be up to date before merging", async () => {
    expect({
      ruleset: await requiresUpToDate(ruleset("strict"), {}),
      classic: await requiresUpToDate([], {
        required_status_checks: { strict: true },
      }),
      neither: await requiresUpToDate(ruleset("loose"), {
        required_status_checks: { strict: false },
      }),
    }).toEqual({ ruleset: true, classic: true, neither: undefined });
  });
});
