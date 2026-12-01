import { describe, it, expect, vi } from "vitest";
import { getBranchRule } from "./platform-github-branch-rule.js";
import { Octokit } from "octokit";

const RULES = "GET /repos/{owner}/{repo}/rules/branches/{branch}";

async function requiresConversationResolution(
  rules: unknown[],
  classic: unknown,
) {
  const ok = new Octokit();

  vi.spyOn(ok as any, "request").mockImplementation(async (route: unknown) => ({
    data: route === RULES ? rules : classic,
  }));

  return (await getBranchRule(ok, "re-cinq/lore", "main"))
    .requiresConversationResolution;
}

const ruleset = (resolution: "required" | "optional") => [
  {
    type: "pull_request",
    parameters: {
      required_approving_review_count: 0,
      required_review_thread_resolution: resolution === "required",
    },
  },
];

describe("Branch rule conversation resolution", () => {
  it("marks requiresConversationResolution when a ruleset or classic protection wants every conversation resolved before merging", async () => {
    expect({
      ruleset: await requiresConversationResolution(ruleset("required"), {}),
      classic: await requiresConversationResolution([], {
        required_conversation_resolution: { enabled: true },
      }),
      neither: await requiresConversationResolution(ruleset("optional"), {
        required_conversation_resolution: { enabled: false },
      }),
    }).toEqual({ ruleset: true, classic: true, neither: undefined });
  });

  it("leaves requiresConversationResolution unset when classic protection answers 403 and no ruleset asks for it", async () => {
    const ok = new Octokit();

    vi.spyOn(ok as any, "request").mockImplementation(
      async (route: unknown) => {
        if (route === RULES) {
          return { data: [] };
        }
        throw Object.assign(new Error("Resource not accessible"), {
          status: 403,
        });
      },
    );
    const rule = await getBranchRule(ok, "re-cinq/lore", "main");

    expect({
      readable: rule.classicProtectionReadable,
      resolution: rule.requiresConversationResolution,
    }).toEqual({ readable: false, resolution: undefined });
  });
});
