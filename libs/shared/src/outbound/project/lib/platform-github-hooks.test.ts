import { describe, expect, it, vi } from "vitest";
import type { Octokit } from "octokit";
import { listHooks } from "./platform-github-hooks.js";
import { PlatformGitHub } from "./platform-github.js";

const appAsked: unknown[] = [];

vi.mock("octokit", () => ({
  Octokit: class {
    hook = { before: () => {} };
    rest = {
      repos: {
        listWebhooks: async (params: unknown) => {
          appAsked.push(params);

          return { data: [] };
        },
      },
    };
  },
}));

function octokitAnswering(listWebhooks: (params: unknown) => Promise<unknown>) {
  return { rest: { repos: { listWebhooks } } } as unknown as Octokit;
}

describe("listHooks", () => {
  it("asks GitHub for 100 hooks of re-cinq/lore and answers hook 7 as GitHub sent it", async () => {
    const asked: unknown[] = [];
    const hook = {
      id: 7,
      active: true,
      events: ["push"],
      config: { url: "https://lore-events.gcp.re-cinq.com/api/events" },
      last_response: { code: 200, status: "active" },
    };
    const ok = octokitAnswering(async (params) => {
      asked.push(params);

      return { data: [hook] };
    });

    expect({ hooks: await listHooks(ok, "re-cinq/lore"), asked }).toEqual({
      hooks: [hook],
      asked: [{ owner: "re-cinq", repo: "lore", per_page: 100 }],
    });
  });

  it("rejects with GitHub's 403 when the client may not read re-cinq/lore's hooks", async () => {
    const refusal = Object.assign(
      new Error("Resource not accessible by integration"),
      {
        status: 403,
      },
    );
    const ok = octokitAnswering(async () => {
      throw refusal;
    });

    await expect(listHooks(ok, "re-cinq/lore")).rejects.toBe(refusal);
  });

  it("lists re-cinq/lore's hooks through PlatformGitHub's own client, answering none when GitHub has none", async () => {
    appAsked.length = 0;
    const github = new PlatformGitHub({ GITHUB_TOKEN: "gh-token" });

    expect({ hooks: await github.listHooks("re-cinq/lore"), appAsked }).toEqual(
      {
        hooks: [],
        appAsked: [{ owner: "re-cinq", repo: "lore", per_page: 100 }],
      },
    );
  });
});
