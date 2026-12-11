import { describe, expect, it } from "vitest";
import type { LoreClient } from "../lore-client.js";
import { createTestLore, type Seed } from "../testing.js";

type GitViews = ReturnType<LoreClient["project"]>["git"];

const SHA_PATTERN = /^[0-9a-f]{40}$/;
const FEATURE = "feature/x";
const FIRST_COMMIT = {
  sha: "c1",
  message: "first",
  date: "2026-12-01T00:00:00.000Z",
};
const seed = (): Seed => ({
  repos: {
    "acme/payments": {
      git: {
        defaultBranch: "main",
        branches: { main: "sha-main", [FEATURE]: "sha-x" },
        files: {
          main: { "README.md": "# Main" },
          [FEATURE]: { "README.md": "# Feature" },
        },
        commits: { main: [FIRST_COMMIT], [FEATURE]: [FIRST_COMMIT] },
        pulls: [
          { number: 3, title: "Old", state: "closed", branch: "feature/y" },
          { number: 7, title: "Retry", state: "open", branch: FEATURE },
        ],
      },
    },
  },
});
const lore = (scopes: ("read" | "write" | "admin")[] = ["admin"]) =>
  createTestLore(seed(), { scopes });
const git = (client = lore()) => client.project("acme/payments").git;
const refusalOf = (call: Promise<unknown>) =>
  call.then(
    () => "answered",
    ({ code, status, reason }: Record<string, unknown>) => ({
      code,
      status,
      reason,
    }),
  );
const NOT_FOUND = { code: "not_found", status: 404 };
const CONFLICT = { code: "conflict", status: 409 };

describe("the fake Lore's git branch writes", () => {
  it("creates lore/new at sha-x, which git.branch then reads, and refuses to create feature/x again as conflict", async () => {
    const views = git();

    const created = await views.createBranch("lore/new", "sha-x");

    expect({
      created,
      read: await views.branch("lore/new"),
      again: await refusalOf(views.createBranch(FEATURE, "sha-main")),
    }).toEqual({
      created: { name: "lore/new", sha: "sha-x" },
      read: { name: "lore/new", sha: "sha-x" },
      again: expect.objectContaining(CONFLICT),
    });
  });

  it("moves feature/x to sha-main, and leaves it at sha-x when expectedSha is sha-other", async () => {
    const views = git();

    const refused = await refusalOf(
      views.resetBranch(FEATURE, "sha-main", { expectedSha: "sha-other" }),
    );
    const unmoved = await views.branch(FEATURE);
    const moved = await views.resetBranch(FEATURE, "sha-main", {
      expectedSha: "sha-x",
    });

    expect({
      refused,
      unmoved,
      moved,
      read: await views.branch(FEATURE),
    }).toEqual({
      refused: expect.objectContaining(CONFLICT),
      unmoved: { name: FEATURE, sha: "sha-x" },
      moved: { name: FEATURE, sha: "sha-main" },
      read: { name: FEATURE, sha: "sha-main" },
    });
  });

  it("moves feature/x to sha-main and keeps the backup tag at sha-x, refusing a second reset with the same tag as conflict and leaving the branch alone", async () => {
    const views = git();

    const moved = await views.resetBranch(FEATURE, "sha-main", {
      expectedSha: "sha-x",
      backupTag: "backup/x",
    });
    const again = await refusalOf(
      views.resetBranch(FEATURE, "sha-x", {
        expectedSha: "sha-main",
        backupTag: "backup/x",
      }),
    );

    expect({ moved, again, read: await views.branch(FEATURE) }).toEqual({
      moved: { name: FEATURE, sha: "sha-main" },
      again: expect.objectContaining(CONFLICT),
      read: { name: FEATURE, sha: "sha-main" },
    });
  });

  it("refuses a reset with a backup tag as conflict when feature/x is not at expectedSha, and as bad_request when expectedSha is missing, tagging nothing", async () => {
    const views = git();

    const stale = await refusalOf(
      views.resetBranch(FEATURE, "sha-main", {
        expectedSha: "sha-other",
        backupTag: "backup/x",
      }),
    );
    const unguarded = await refusalOf(
      views.resetBranch(FEATURE, "sha-main", { backupTag: "backup/x" }),
    );
    const retried = await views.resetBranch(FEATURE, "sha-main", {
      expectedSha: "sha-x",
      backupTag: "backup/x",
    });

    expect({ stale, unguarded, retried }).toEqual({
      stale: expect.objectContaining(CONFLICT),
      unguarded: expect.objectContaining({ status: 400 }),
      retried: { name: FEATURE, sha: "sha-main" },
    });
  });

  it("refuses to reset main as forbidden, saying the default branch cannot be reset, and leaves it at sha-main", async () => {
    const views = git();

    const refused = await refusalOf(views.resetBranch("main", "sha-x"));

    expect({ refused, read: await views.branch("main") }).toEqual({
      refused: {
        code: "forbidden",
        status: 403,
        reason: "the default branch cannot be reset",
      },
      read: { name: "main", sha: "sha-main" },
    });
  });
});

describe("the fake Lore's git commits", () => {
  const CHANGES = [
    { path: "src/new.ts", mode: "100644" as const, text: "export {};" },
    { path: "README.md", delete: true as const },
    {
      path: "bin/run.sh",
      mode: "100755" as const,
      base64: Buffer.from("echo hi").toString("base64"),
    },
  ];

  it("commits a text file, a deletion and an executable base64 file to feature/x, readable through the git reads", async () => {
    const views = git();

    const { sha } = await views.commit(FEATURE, {
      message: "feat: add run script",
      changes: CHANGES,
    });

    expect({
      sha,
      head: await views.branch(FEATURE),
      text: await views.file("src/new.ts", { ref: FEATURE }),
      script: await views.file("bin/run.sh", { ref: FEATURE }),
      deleted: await refusalOf(views.file("README.md", { ref: FEATURE })),
      commits: (await views.commits({ ref: FEATURE })).commits.map(
        ({ sha: commitSha, message }) => ({ sha: commitSha, message }),
      ),
    }).toEqual({
      sha: expect.stringMatching(SHA_PATTERN),
      head: { name: FEATURE, sha },
      text: { path: "src/new.ts", ref: FEATURE, text: "export {};" },
      script: { path: "bin/run.sh", ref: FEATURE, text: "echo hi" },
      deleted: expect.objectContaining(NOT_FOUND),
      commits: [
        { sha, message: "feat: add run script" },
        { sha: "c1", message: "first" },
      ],
    });
  });

  it("answers two different shas for two commits in a row", async () => {
    const views = git();
    const change = [{ path: "a.txt", mode: "100644" as const, text: "a" }];

    const first = await views.commit(FEATURE, {
      message: "one",
      changes: change,
    });
    const second = await views.commit(FEATURE, {
      message: "two",
      changes: change,
    });

    expect(first.sha).not.toEqual(second.sha);
  });

  it("refuses a commit to main as forbidden, saying the default branch takes no commit, and leaves main at sha-main", async () => {
    const views = git();

    const refused = await refusalOf(
      views.commit("main", { message: "no", changes: CHANGES }),
    );

    expect({ refused, read: await views.branch("main") }).toEqual({
      refused: {
        code: "forbidden",
        status: 403,
        reason: "the default branch takes no commit",
      },
      read: { name: "main", sha: "sha-main" },
    });
  });

  it("refuses a commit whose expectedHeadSha is sha-other as conflict, and leaves feature/x at sha-x", async () => {
    const views = git();

    const refused = await refusalOf(
      views.commit(FEATURE, {
        message: "stale",
        changes: CHANGES,
        expectedHeadSha: "sha-other",
      }),
    );

    expect({ refused, read: await views.branch(FEATURE) }).toEqual({
      refused: expect.objectContaining(CONFLICT),
      read: { name: FEATURE, sha: "sha-x" },
    });
  });
});

describe("the fake Lore's git pull request writes", () => {
  it("opens pull 8 of lore/new on main as not draft, which git.pulls.openForHead then answers", async () => {
    const views = git();

    await views.createBranch("lore/new", "sha-x");

    const created = await views.pulls.create({
      branch: "lore/new",
      title: "Add thing",
      body: "Refs #1",
    });

    expect({
      created,
      found: await views.pulls.openForHead("lore/new"),
    }).toEqual({
      created: expect.objectContaining({
        number: 8,
        title: "Add thing",
        body: "Refs #1",
        state: "open",
        branch: "lore/new",
        baseBranch: "main",
        draft: false,
      }),
      found: created,
    });
  });

  it("opens a draft pull request when draft is true", async () => {
    const views = git();

    const created = await views.pulls.create({
      branch: FEATURE,
      title: "Wip",
      body: "",
      draft: true,
    });

    expect(created.draft).toEqual(true);
  });

  it("closes pull 7 with a new title, which git.pulls.get agrees with and openForHead no longer answers", async () => {
    const views = git();

    const updated = await views.pulls.update(7, {
      title: "Retry better",
      state: "closed",
    });

    expect({
      updated,
      read: await views.pulls.get(7),
      open: await views.pulls.openForHead(FEATURE),
    }).toEqual({
      updated: expect.objectContaining({
        number: 7,
        title: "Retry better",
        state: "closed",
        closedAt: expect.any(String),
      }),
      read: updated,
      open: null,
    });
  });

  it("refuses to update pull 99 as not_found", async () => {
    expect(await refusalOf(git().pulls.update(99, { title: "x" }))).toEqual(
      expect.objectContaining(NOT_FOUND),
    );
  });
});

describe("the fake Lore's git writes with a read token and for an absent repository", () => {
  const CASES: [string, (views: GitViews) => Promise<unknown>][] = [
    ["createBranch", (views) => views.createBranch("lore/new", "sha-x")],
    ["resetBranch", (views) => views.resetBranch(FEATURE, "sha-main")],
    [
      "commit",
      (views) =>
        views.commit(FEATURE, {
          message: "m",
          changes: [{ path: "a", mode: "100644", text: "a" }],
        }),
    ],
    [
      "pulls.create",
      (views) => views.pulls.create({ branch: FEATURE, title: "t", body: "b" }),
    ],
    ["pulls.update", (views) => views.pulls.update(7, { title: "t" })],
  ];

  it.each(CASES)(
    "refuses git.%s with a read token as insufficient_scope",
    async (_name, call) => {
      expect(await refusalOf(call(git(lore(["read"]))))).toEqual(
        expect.objectContaining({ code: "insufficient_scope", status: 403 }),
      );
    },
  );

  it("refuses to create a branch in acme/ghost, which the seed lacks, as not_found", async () => {
    const absent = lore().project("acme/ghost").git;

    expect(await refusalOf(absent.createBranch("lore/new", "sha-x"))).toEqual(
      expect.objectContaining(NOT_FOUND),
    );
  });

  it("refuses a reset of and a commit to lore/absent, a branch the seed lacks, as not_found", async () => {
    const views = git();

    expect({
      reset: await refusalOf(views.resetBranch("lore/absent", "sha-x")),
      commit: await refusalOf(
        views.commit("lore/absent", {
          message: "Add a",
          changes: [{ path: "a.md", mode: "100644", text: "a" }],
        }),
      ),
    }).toEqual({
      reset: expect.objectContaining(NOT_FOUND),
      commit: expect.objectContaining(NOT_FOUND),
    });
  });
});
