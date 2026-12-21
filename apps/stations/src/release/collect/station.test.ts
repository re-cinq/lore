import { describe, expect, it } from "vitest";
import type { Tools } from "@re-cinq/floor-station";
import {
  releaseCollectHandle,
  NOT_A_RELEASE,
  type ReleaseCollectDeps,
} from "./station.js";
import { runCoordinates } from "../../test-helpers/brief.fixtures.js";

const PR_7 = {
  repo: "re-cinq/lore",
  number: 7,
  title: "Show the release on the changelog",
  branch: "feat/release",
  state: "merged" as const,
  labels: [],
  url: "https://github.com/re-cinq/lore/pull/7",
  author: "alice",
  mergedAt: "2026-11-10T10:00:00Z",
};

const HEAD = { sha: "bbb222", committedAt: "2026-11-20T09:30:00Z" };
const TAGGED = { sha: "aaa111", committedAt: "2026-11-02T08:00:00Z" };

function scene(over: Partial<ReleaseCollectDeps> = {}) {
  const produced: Record<string, string> = {};
  const asked: unknown[] = [];
  const tools: Tools = {
    read: () => Promise.resolve(Buffer.from("")),
    produce: (name, bytes) => {
      produced[name] = bytes.toString("utf8");

      return Promise.resolve();
    },
    modelCall: () => Promise.resolve(),
    start: () => Promise.reject(new Error("unexpected start")),
    signal: new AbortController().signal,
  };
  const deps: ReleaseCollectDeps = {
    head: () => Promise.resolve(HEAD),
    mirror: () => Promise.resolve(null),
    tags: () => Promise.resolve([{ name: "v1.2.0", sha: TAGGED.sha }]),
    recordedVersion: () => Promise.resolve("v1.2.0"),
    commit: () => Promise.resolve(TAGGED),
    closedWork: (repo, bounds) => {
      asked.push({ repo, bounds });

      return Promise.resolve({ merged: [PR_7], closed: [] });
    },
    ...over,
  };

  return { handle: releaseCollectHandle(deps), tools, produced, asked };
}

const brief = (needs: Record<string, string>) => ({
  visitId: "0b0e6b1e-0000-4000-8000-000000000003",
  ...runCoordinates,
  iteration: 1,
  needs,
});

const NEEDS = { release_repo: "re-cinq/lore" };

describe("the release-collect station", () => {
  it("pins bbb222, reads from the v1.2.0 commit time and produces the values and the changes file with pull request 7", async () => {
    const { handle, tools, produced, asked } = scene();
    const report = await handle(brief(NEEDS), tools);

    expect({
      report,
      asked,
      file: JSON.parse(produced.release_changes ?? "{}"),
    }).toMatchObject({
      report: {
        outcome: "success",
        produced: {
          release_sha: "bbb222",
          previous_tag: "v1.2.0",
          range_from: "2026-11-02T08:00:00.000Z",
          range_to: "2026-11-20T09:30:00.000Z",
        },
      },
      asked: [
        { repo: "re-cinq/lore", bounds: { from: "2026-11-02T08:00:00Z" } },
      ],
      file: {
        repo: "re-cinq/lore",
        previous_tag: "v1.2.0",
        sha: "bbb222",
        changes: [{ kind: "pr", number: 7, people: ["alice"] }],
      },
    });
  });

  it("produces no previous_tag and no range_from for a repo with no tag, reading all merged work", async () => {
    const { handle, tools, produced, asked } = scene({
      tags: () => Promise.resolve([]),
    });
    const report = await handle(brief(NEEDS), tools);

    expect({
      report,
      asked,
      file: JSON.parse(produced.release_changes ?? "{}"),
    }).toMatchObject({
      report: {
        outcome: "success",
        produced: {
          release_sha: "bbb222",
          range_to: "2026-11-20T09:30:00.000Z",
        },
      },
      asked: [{ bounds: { from: "1970-01-01T00:00:00.000Z" } }],
      file: { previous_tag: null, range_from: null, sha: "bbb222" },
    });
    expect(report.produced).not.toHaveProperty("previous_tag");
    expect(report.produced).not.toHaveProperty("range_from");
  });

  it("reports empty and produces nothing when v1.2.0 already sits on bbb222", async () => {
    const { handle, tools, produced, asked } = scene({
      tags: () => Promise.resolve([{ name: "v1.2.0", sha: HEAD.sha }]),
    });

    expect({
      report: await handle(brief(NEEDS), tools),
      produced,
      asked,
    }).toEqual({ report: { outcome: "empty" }, produced: {}, asked: [] });
  });

  it("reports empty and produces nothing when no pull request merged since v1.2.0", async () => {
    const { handle, tools, produced } = scene({
      closedWork: () => Promise.resolve({ merged: [], closed: [] }),
    });

    expect({ report: await handle(brief(NEEDS), tools), produced }).toEqual({
      report: { outcome: "empty" },
      produced: {},
    });
  });

  it("reports empty when the only pull request merged after the head commit", async () => {
    const { handle, tools } = scene({
      closedWork: () =>
        Promise.resolve({
          merged: [{ ...PR_7, mergedAt: "2026-11-21T10:00:00Z" }],
          closed: [],
        }),
    });

    expect(await handle(brief(NEEDS), tools)).toEqual({ outcome: "empty" });
  });

  it("reports failed with the GitHub error when re-cinq/lore cannot be read", async () => {
    const { handle, tools, produced } = scene({
      head: () => Promise.reject(new Error("GitHub API 502")),
    });

    expect({ report: await handle(brief(NEEDS), tools), produced }).toEqual({
      report: { outcome: "failed", error: "GitHub API 502" },
      produced: {},
    });
  });

  it("reports failed when the run carries no release_repo", async () => {
    const { handle, tools } = scene();

    expect(await handle(brief({}), tools)).toEqual({
      outcome: "failed",
      error: NOT_A_RELEASE,
    });
  });

  it("counts from the mirror's v1.1.1 when the repo itself holds only v0.1.0", async () => {
    const tagsOf: Record<string, { name: string; sha: string }[]> = {
      "re-cinq/lore": [{ name: "v0.1.0", sha: "ccc333" }],
      "re-cinq/lore-public": [{ name: "v1.1.1", sha: TAGGED.sha }],
    };
    const { handle, tools } = scene({
      mirror: () => Promise.resolve("re-cinq/lore-public"),
      tags: (repo) => Promise.resolve(tagsOf[repo] ?? []),
    });

    expect(await handle(brief(NEEDS), tools)).toMatchObject({
      outcome: "success",
      produced: {
        previous_tag: "v1.1.1",
        range_from: "2026-11-02T08:00:00.000Z",
      },
    });
  });

  describe("with v1.3.0 tagged by hand on bbb222 after Lore recorded v1.2.0", () => {
    const handTagged = {
      tags: () =>
        Promise.resolve([
          { name: "v1.2.0", sha: TAGGED.sha },
          { name: "v1.3.0", sha: HEAD.sha },
        ]),
      commit: (_repo: string, sha: string) =>
        Promise.resolve(sha === HEAD.sha ? HEAD : TAGGED),
    };

    it("adopts v1.3.0 at bbb222, reading from the v1.2.0 commit time", async () => {
      const { handle, tools, produced, asked } = scene(handTagged);
      const report = await handle(brief(NEEDS), tools);

      expect({
        report,
        asked,
        file: JSON.parse(produced.release_changes ?? "{}"),
      }).toMatchObject({
        report: {
          outcome: "success",
          produced: {
            adopted_tag: "v1.3.0",
            release_sha: "bbb222",
            previous_tag: "v1.2.0",
            range_from: "2026-11-02T08:00:00.000Z",
            range_to: "2026-11-20T09:30:00.000Z",
          },
        },
        asked: [{ bounds: { from: "2026-11-02T08:00:00Z" } }],
        file: { previous_tag: "v1.2.0", sha: "bbb222" },
      });
    });

    it("adopts v1.3.0 even when nothing merged since v1.2.0", async () => {
      const { handle, tools } = scene({
        ...handTagged,
        closedWork: () => Promise.resolve({ merged: [], closed: [] }),
      });

      expect(await handle(brief(NEEDS), tools)).toMatchObject({
        outcome: "success",
        produced: { adopted_tag: "v1.3.0", release_sha: "bbb222" },
      });
    });

    it("reports empty when Lore already recorded v1.3.0", async () => {
      const { handle, tools } = scene({
        ...handTagged,
        recordedVersion: () => Promise.resolve("v1.3.0"),
      });

      expect(await handle(brief(NEEDS), tools)).toEqual({ outcome: "empty" });
    });

    it("reports empty when Lore recorded no release at all", async () => {
      const { handle, tools } = scene({
        ...handTagged,
        recordedVersion: () => Promise.resolve(null),
      });

      expect(await handle(brief(NEEDS), tools)).toEqual({ outcome: "empty" });
    });
  });

  it("pins the adopted v1.3.0 at ccc333, not the head bbb222 that moved past it", async () => {
    const taggedByHand = { sha: "ccc333", committedAt: "2026-11-15T12:00:00Z" };
    const { handle, tools, produced } = scene({
      tags: () =>
        Promise.resolve([
          { name: "v1.2.0", sha: TAGGED.sha },
          { name: "v1.3.0", sha: taggedByHand.sha },
        ]),
      commit: (_repo, sha) =>
        Promise.resolve(sha === taggedByHand.sha ? taggedByHand : TAGGED),
    });
    const report = await handle(brief(NEEDS), tools);

    expect({
      report,
      file: JSON.parse(produced.release_changes ?? "{}"),
    }).toMatchObject({
      report: {
        outcome: "success",
        produced: {
          adopted_tag: "v1.3.0",
          release_sha: "ccc333",
          range_to: "2026-11-15T12:00:00.000Z",
        },
      },
      file: { sha: "ccc333", range_to: "2026-11-15T12:00:00.000Z" },
    });
  });

  it("adopts only v1.3.0 and counts from v1.2.5 when both are newer than the recorded v1.2.0", async () => {
    const between = { sha: "ccc333", committedAt: "2026-11-10T12:00:00Z" };
    const commits: Record<string, typeof HEAD> = {
      [HEAD.sha]: HEAD,
      [between.sha]: between,
    };
    const { handle, tools, asked } = scene({
      tags: () =>
        Promise.resolve([
          { name: "v1.2.0", sha: TAGGED.sha },
          { name: "v1.2.5", sha: between.sha },
          { name: "v1.3.0", sha: HEAD.sha },
        ]),
      commit: (_repo, sha) => Promise.resolve(commits[sha] ?? TAGGED),
    });
    const report = await handle(brief(NEEDS), tools);

    expect({ report, asked }).toMatchObject({
      report: {
        outcome: "success",
        produced: {
          adopted_tag: "v1.3.0",
          release_sha: "bbb222",
          previous_tag: "v1.2.5",
          range_from: "2026-11-10T12:00:00.000Z",
        },
      },
      asked: [{ bounds: { from: "2026-11-10T12:00:00Z" } }],
    });
  });

  it("produces no adopted_tag for a release after v1.2.0, which Lore recorded", async () => {
    const { handle, tools } = scene();
    const report = await handle(brief(NEEDS), tools);

    expect(report.produced).not.toHaveProperty("adopted_tag");
  });

  it("counts pull request 8, whose merge made bbb222 one second before GitHub recorded it merged, and ends the range at that merge", async () => {
    const landing = {
      ...PR_7,
      number: 8,
      mergedAt: "2026-11-20T09:30:01Z",
      mergeSha: HEAD.sha,
    };
    const { handle, tools, produced } = scene({
      closedWork: () =>
        Promise.resolve({ merged: [PR_7, landing], closed: [] }),
    });
    const report = await handle(brief(NEEDS), tools);

    expect({
      range_to: report.produced?.range_to,
      numbers: (
        JSON.parse(produced.release_changes ?? "{}") as {
          changes: { number: number }[];
        }
      ).changes.map((change) => change.number),
    }).toEqual({ range_to: "2026-11-20T09:30:01.000Z", numbers: [8, 7] });
  });

  it("ends the range at the bbb222 commit time when GitHub recorded pull request 8, whose merge made it, as merged one second earlier", async () => {
    const landing = {
      ...PR_7,
      number: 8,
      mergedAt: "2026-11-20T09:29:59Z",
      mergeSha: HEAD.sha,
    };
    const { handle, tools } = scene({
      closedWork: () =>
        Promise.resolve({ merged: [PR_7, landing], closed: [] }),
    });
    const report = await handle(brief(NEEDS), tools);

    expect(report.produced?.range_to).toBe("2026-11-20T09:30:00.000Z");
  });

  it("leaves out pull request 6, whose merge made the v1.2.0 commit, and starts the range at that merge", async () => {
    const released = {
      ...PR_7,
      number: 6,
      mergedAt: "2026-11-02T08:00:01Z",
      mergeSha: TAGGED.sha,
    };
    const { handle, tools, produced } = scene({
      closedWork: () =>
        Promise.resolve({ merged: [PR_7, released], closed: [] }),
    });
    const report = await handle(brief(NEEDS), tools);

    expect({
      range_from: report.produced?.range_from,
      numbers: (
        JSON.parse(produced.release_changes ?? "{}") as {
          changes: { number: number }[];
        }
      ).changes.map((change) => change.number),
    }).toEqual({ range_from: "2026-11-02T08:00:01.000Z", numbers: [7] });
  });
});
