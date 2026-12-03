import { describe, it, expect } from "vitest";
import { Project } from "../lib/project.js";
import { InMemoryChangelogWeeks } from "../changelog-weeks/changelog-weeks-memory.js";
import { InMemoryChangelogReleases } from "../changelog-releases/changelog-releases-memory.js";
import type { ChangelogReleaseWrite } from "../changelog-releases/changelog-releases-port.js";

async function stored() {
  const weeks = new InMemoryChangelogWeeks();
  const releases = new InMemoryChangelogReleases();

  await weeks.upsert({
    repo: "a/b",
    weekKey: "2026-W47",
    intro: "a",
    changes: [],
  });
  await weeks.upsert({
    repo: "c/d",
    weekKey: "2026-W48",
    intro: "c",
    changes: [],
  });
  await weeks.upsert({
    repo: "a/b",
    weekKey: "2026-W46",
    intro: "a",
    changes: [],
  });
  await releases.upsert(release("a/b", "v1.1.0", "2026-11-20T10:00:00Z"));
  await releases.upsert(release("c/d", "v9.0.0", "2026-11-30T10:00:00Z"));

  return new Project(
    "a/b",
    new Map<string, unknown>([
      ["changelogWeeks", weeks],
      ["changelogReleases", releases],
    ]),
    {},
  ).changelog;
}

function release(repo: string, version: string, rangeTo: string) {
  return {
    repo,
    version,
    previousTag: null,
    sha: "abc123",
    bump: "minor",
    rangeFrom: null,
    rangeTo: new Date(rangeTo),
    summary: `${version} for ${repo}`,
    changes: [],
    releaseUrl: null,
    publishedTo: null,
  } satisfies ChangelogReleaseWrite;
}

describe("the changelog of a/b", () => {
  it("lists 2026-W47 then 2026-W46, and not c/d's 2026-W48", async () => {
    const changelog = await stored();

    const weeks = await changelog.weeks({ limit: 10 });

    expect(weeks.map((week) => week.weekKey)).toEqual(["2026-W47", "2026-W46"]);
  });

  it("lists only 2026-W46 before 2026-W47", async () => {
    const changelog = await stored();

    const weeks = await changelog.weeks({ before: "2026-W47", limit: 10 });

    expect(weeks.map((week) => week.weekKey)).toEqual(["2026-W46"]);
  });

  it("lists release v1.1.0 alone, not c/d's v9.0.0", async () => {
    const changelog = await stored();

    const releases = await changelog.releases({ limit: 10 });

    expect(releases.map((row) => row.version)).toEqual(["v1.1.0"]);
  });

  it("answers v1.1.0 as the latest release though c/d's v9.0.0 is newer", async () => {
    const changelog = await stored();

    expect(await changelog.latestRelease()).toMatchObject({
      repo: "a/b",
      version: "v1.1.0",
    });
  });

  it("answers no latest release for e/f, which has none", async () => {
    const changelog = new Project(
      "e/f",
      new Map<string, unknown>([
        ["changelogWeeks", new InMemoryChangelogWeeks()],
        ["changelogReleases", new InMemoryChangelogReleases()],
      ]),
      {},
    ).changelog;

    expect(await changelog.latestRelease()).toBeNull();
  });
});
