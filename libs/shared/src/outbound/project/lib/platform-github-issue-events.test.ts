import { describe, expect, it, vi } from "vitest";
import { PlatformGitHub } from "./platform-github.js";

const asked: Array<{ endpoint: unknown; params: unknown }> = [];
const listEventsFn = async () => ({ data: [] });

vi.mock("octokit", () => ({
  Octokit: class {
    hook = { before: () => {} };
    rest = { issues: { listEvents: listEventsFn } };
    paginate = async (endpoint: unknown, params: unknown) => {
      asked.push({ endpoint, params });

      return [
        {
          event: "labeled",
          label: { name: "priority:high" },
          created_at: "2026-11-27T08:00:00Z",
          actor: { id: 4242, type: "User" },
        },
        {
          event: "labeled",
          label: { name: null },
          created_at: "2026-11-27T08:30:00Z",
          actor: { id: 77, type: "Bot" },
        },
        {
          event: "closed",
          created_at: "2026-11-27T12:00:00Z",
          actor: null,
        },
      ];
    };
  },
}));

describe("PlatformGitHub.listIssueEvents", () => {
  it("paginates issues.listEvents for the repo and issue and maps label names while omitting null or absent labels", async () => {
    asked.length = 0;
    const gh = new PlatformGitHub({ GITHUB_TOKEN: "gh-token" });

    const events = await gh.listIssueEvents("re-cinq/lore", 42);

    expect(asked).toEqual([
      {
        endpoint: listEventsFn,
        params: {
          owner: "re-cinq",
          repo: "lore",
          issue_number: 42,
          per_page: 100,
        },
      },
    ]);
    expect(events).toEqual([
      {
        event: "labeled",
        label: "priority:high",
        createdAt: "2026-11-27T08:00:00Z",
        actorId: 4242,
        actorIsBot: false,
      },
      {
        event: "labeled",
        createdAt: "2026-11-27T08:30:00Z",
        actorId: 77,
        actorIsBot: true,
      },
      {
        event: "closed",
        createdAt: "2026-11-27T12:00:00Z",
      },
    ]);
  });
});
