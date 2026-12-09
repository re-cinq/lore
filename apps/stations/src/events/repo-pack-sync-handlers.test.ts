import { describe, expect, it } from "vitest";
import {
  REPO_PACK_SYNC_EVENTS,
  repoPackSyncHandlers,
  repoPackSyncLine,
} from "./repo-pack-sync-handlers.js";

function scene(defaultBranch: string | null = "main") {
  const looked: string[] = [];
  const synced: string[] = [];
  const handlers = repoPackSyncHandlers({
    defaultBranch: async (repo) => {
      looked.push(repo);

      return defaultBranch;
    },
    sync: async (repo) => {
      synced.push(repo);

      return "unchanged at 9a7b72d";
    },
  });

  return {
    looked,
    synced,
    onPush: (params: Record<string, unknown>) =>
      handlers.get("github.push")?.(params, {} as never),
  };
}

describe("repoPackSyncHandlers", () => {
  it("answers a push and no other event", () => {
    expect({
      events: REPO_PACK_SYNC_EVENTS,
      handled: [
        ...repoPackSyncHandlers({
          defaultBranch: async () => "main",
          sync: async () => "",
        }).keys(),
      ],
    }).toEqual({ events: ["github.push"], handled: ["github.push"] });
  });

  it("asks for the sync of acme/widgets once for a push to main, its default branch", async () => {
    const { synced, onPush } = scene("main");

    await onPush({ repo: "acme/widgets", branch: "main" });

    expect(synced).toEqual(["acme/widgets"]);
  });

  it("asks nothing for a push to feature/x when the default branch is main", async () => {
    const { synced, onPush } = scene("main");

    await onPush({ repo: "acme/widgets", branch: "feature/x" });

    expect(synced).toEqual([]);
  });

  it("asks nothing for a push to a repository Lore has not onboarded", async () => {
    const { synced, onPush } = scene(null);

    await onPush({ repo: "acme/widgets", branch: "main" });

    expect(synced).toEqual([]);
  });

  it.each([
    ["no repository", { branch: "main" }],
    ["no branch", { repo: "acme/widgets" }],
  ])(
    "asks nothing and looks up no default branch for a push with %s",
    async (_name, params) => {
      const { looked, synced, onPush } = scene("main");

      await onPush(params);

      expect({ looked, synced }).toEqual({ looked: [], synced: [] });
    },
  );
});

describe("repoPackSyncLine", () => {
  it("reads applied 9a7b72d with 1 changed and 0 refused from lore-api's 200", () => {
    expect(
      repoPackSyncLine({
        status: 200,
        body: JSON.stringify({
          status: "applied",
          commit: "9a7b72d",
          changed: ["variant/reviewer"],
          refused: [],
        }),
      }),
    ).toBe("applied 9a7b72d: 1 changed, 0 refused");
  });

  it("reads unchanged at 9a7b72d from lore-api's 200", () => {
    expect(
      repoPackSyncLine({
        status: 200,
        body: '{"status":"unchanged","commit":"9a7b72d"}',
      }),
    ).toBe("unchanged at 9a7b72d");
  });

  it("reads a failed sync as a line and does not throw, since the tick asks again", () => {
    expect(
      repoPackSyncLine({
        status: 200,
        body: '{"status":"failed","error":"HTTP 502"}',
      }),
    ).toBe("failed: HTTP 502");
  });

  it("reads a held lease as lease held", () => {
    expect(
      repoPackSyncLine({ status: 200, body: '{"skipped":"lease held"}' }),
    ).toBe("lease held");
  });

  it.each([503, 429])(
    "throws HTTP %s with what lore-api said, so the delivery is tried again",
    (status) => {
      expect(() =>
        repoPackSyncLine({ status, body: '{"error":"later"}' }),
      ).toThrow(new Error(`HTTP ${String(status)} {"error":"later"}`));
    },
  );

  it("reads HTTP 403 as a line and does not throw, since asking again would be refused again", () => {
    expect(repoPackSyncLine({ status: 403, body: '{"error":"no"}' })).toBe(
      'HTTP 403 {"error":"no"}',
    );
  });

  it("throws on a 200 whose body <html> is not a sync result", () => {
    expect(() => repoPackSyncLine({ status: 200, body: "<html>" })).toThrow(
      new Error("200 with an unreadable answer: <html>"),
    );
  });
});
