import { describe, expect, it } from "vitest";
import { createTestLore, type Seed } from "../testing.js";

const NEWEST = {
  sha: "c3",
  parents: ["c2"],
  author: "ada",
  message: "third",
  date: "2026-12-03T00:00:00.000Z",
  files: [{ filename: "c.ts", status: "added" }],
};
const MIDDLE = {
  sha: "c2",
  parents: ["c1", "c0"],
  message: "second",
  date: "2026-12-02T00:00:00.000Z",
};
const OLDEST = {
  sha: "c1",
  message: "first",
  date: "2026-12-01T00:00:00.000Z",
};
const OPEN_PULL = {
  number: 7,
  title: "Retry",
  state: "open" as const,
  branch: "feature/x",
};
const CHECK_RUN = {
  id: 1,
  name: "test",
  status: "completed",
  conclusion: "success",
  app: "github-actions",
};
const STATUS = {
  context: "ci/legacy",
  state: "success",
  description: null,
  targetUrl: null,
};
const seed = (): Seed => ({
  repos: {
    "acme/payments": {
      git: {
        defaultBranch: "trunk",
        visibility: "public",
        branches: { "feature/x": "sha-x" },
        files: {
          trunk: { "README.md": "# Trunk" },
          "feature/x": { "README.md": "# Feature" },
        },
        commits: {
          trunk: [NEWEST, MIDDLE, OLDEST],
          "feature/x": [
            { sha: "f2", message: "second fix", date: NEWEST.date },
            {
              sha: "f1",
              message: "first fix",
              date: MIDDLE.date,
              author: "ada",
            },
            OLDEST,
          ],
        },
        comparisons: {
          "trunk...feature/x": {
            ahead: 2,
            behind: 1,
            files: [{ filename: "a.ts", status: "modified" }],
          },
        },
        pulls: [
          OPEN_PULL,
          {
            number: 3,
            title: "Old",
            state: "closed",
            branch: "feature/y",
            closedAt: "2026-11-01T00:00:00.000Z",
          },
          {
            number: 4,
            title: "Newer",
            state: "merged",
            branch: "feature/y",
            closedAt: "2026-11-02T00:00:00.000Z",
            mergedAt: "2026-11-02T00:00:00.000Z",
          },
        ],
        checks: {
          "sha-x": { checkRuns: [CHECK_RUN], statuses: [STATUS] },
        },
      },
    },
    "acme/empty": {},
  },
});
const lore = (
  override: Partial<Seed> = {},
  scopes: ("read" | "write" | "admin")[] = ["admin"],
) => createTestLore({ ...seed(), ...override }, { scopes });
const git = (client = lore()) => client.project("acme/payments").git;
const emptyGit = () => lore().project("acme/empty").git;
const refusalOf = (call: Promise<unknown>) =>
  call.then(
    () => "answered",
    ({ code, status }: Record<string, unknown>) => ({ code, status }),
  );
const NOT_FOUND = { code: "not_found", status: 404 };

describe("the fake Lore's git reads", () => {
  it("answers main and private for a repository whose seed names neither, and the seeded facts otherwise", async () => {
    expect({
      defaults: await emptyGit().repository(),
      seeded: await git().repository(),
    }).toEqual({
      defaults: { defaultBranch: "main", visibility: "private" },
      seeded: { defaultBranch: "trunk", visibility: "public" },
    });
  });

  it("answers README.md at a named ref and at the default branch with the ref answered as trunk, not_found for a path the ref lacks", async () => {
    expect({
      named: await git().file("README.md", { ref: "feature/x" }),
      byDefault: await git().file("README.md"),
      missing: await refusalOf(git().file("LICENSE", { ref: "trunk" })),
    }).toEqual({
      named: { path: "README.md", ref: "feature/x", text: "# Feature" },
      byDefault: { path: "README.md", ref: "trunk", text: "# Trunk" },
      missing: NOT_FOUND,
    });
  });

  it("answers the sha of feature/x and not_found for a branch the seed lacks", async () => {
    expect({
      known: await git().branch("feature/x"),
      unknown: await refusalOf(git().branch("feature/none")),
    }).toEqual({
      known: { name: "feature/x", sha: "sha-x" },
      unknown: NOT_FOUND,
    });
  });

  it("answers the seeded comparison of trunk and feature/x, and zeros with no files for a pair the seed lacks", async () => {
    expect({
      seeded: await git().compare("trunk", "feature/x"),
      lacking: await git().compare("trunk", "feature/z"),
    }).toEqual({
      seeded: {
        ahead: 2,
        behind: 1,
        files: [{ filename: "a.ts", status: "modified" }],
      },
      lacking: { ahead: 0, behind: 0, files: [] },
    });
  });

  it("answers the commits of trunk newest first, cut to a limit of 2, and all three when no limit is given", async () => {
    const fewer = await git().commits({ ref: "trunk", limit: 2 });
    const all = await git().commits();
    const pick = ({ sha, message, date }: (typeof fewer.commits)[number]) => ({
      sha,
      message,
      date,
    });

    expect({ fewer, all }).toEqual({
      fewer: { commits: [pick(NEWEST), pick(MIDDLE)] },
      all: { commits: [pick(NEWEST), pick(MIDDLE), pick(OLDEST)] },
    });
  });

  it("answers 20 commits when no limit is named, of 25 seeded", async () => {
    const commits = Array.from({ length: 25 }, (_, index) => ({
      sha: `s${index}`,
      message: `m${index}`,
      date: "2026-12-01T00:00:00.000Z",
    }));
    const client = createTestLore({
      repos: { "acme/payments": { git: { commits: { main: commits } } } },
    });

    const answer = await client.project("acme/payments").git.commits();

    expect(answer.commits.map(({ sha }) => sha)).toEqual(
      commits.slice(0, 20).map(({ sha }) => sha),
    );
  });

  it("answers the files of commit c3, an empty list for c2, and not_found for an unknown sha", async () => {
    expect({
      listed: await git().commitFiles("c3"),
      unlisted: await git().commitFiles("c2"),
      unknown: await refusalOf(git().commitFiles("zzz")),
    }).toEqual({
      listed: { files: [{ filename: "c.ts", status: "added" }] },
      unlisted: { files: [] },
      unknown: NOT_FOUND,
    });
  });

  it("answers the commits of feature/x that trunk lacks, oldest first with the author or null, when commits is asked, and no commits key otherwise", async () => {
    expect({
      asked: await git().compare("trunk", "feature/x", { commits: true }),
      plain: Object.keys(await git().compare("trunk", "feature/x")),
      unseeded: await emptyGit().compare("main", "x", { commits: true }),
    }).toEqual({
      asked: {
        ahead: 2,
        behind: 1,
        files: [{ filename: "a.ts", status: "modified" }],
        commits: [
          { sha: "f1", message: "first fix", author: "ada" },
          { sha: "f2", message: "second fix", author: null },
        ],
      },
      plain: ["ahead", "behind", "files"],
      unseeded: { ahead: 0, behind: 0, files: [], commits: [] },
    });
  });

  it("answers the message and parents of commit c2, no parents for c1, and not_found for an unknown sha", async () => {
    expect({
      merge: await git().commitInfo("c2"),
      root: await git().commitInfo("c1"),
      unknown: await refusalOf(git().commitInfo("zzz")),
    }).toEqual({
      merge: { sha: "c2", message: "second", parents: ["c1", "c0"] },
      root: { sha: "c1", message: "first", parents: [] },
      unknown: NOT_FOUND,
    });
  });

  it("answers the check runs and statuses of sha-x, and two empty lists for a ref the seed lacks", async () => {
    expect({
      seeded: await git().checks("sha-x"),
      lacking: await git().checks("other"),
    }).toEqual({
      seeded: { checkRuns: [CHECK_RUN], statuses: [STATUS] },
      lacking: { checkRuns: [], statuses: [] },
    });
  });
});

describe("the fake Lore's git pull requests", () => {
  const OPEN_VIEW = {
    number: 7,
    title: "Retry",
    state: "open",
    branch: "feature/x",
    baseBranch: null,
    headSha: null,
    draft: false,
    url: expect.any(String),
    author: null,
    body: null,
    createdAt: null,
    mergedAt: null,
    closedAt: null,
    labels: [],
  };

  it("answers the open pull of feature/x, and null for a branch with none open", async () => {
    expect({
      open: await git().pulls.openForHead("feature/x"),
      none: await git().pulls.openForHead("feature/y"),
    }).toEqual({ open: OPEN_VIEW, none: null });
  });

  it("answers pull 4, the latest closed of feature/y, though 3 is closed too; null when none closed", async () => {
    const closed = await git().pulls.lastClosedForHead("feature/y");

    expect({
      number: closed?.number,
      none: await git().pulls.lastClosedForHead("feature/x"),
    }).toEqual({ number: 4, none: null });
  });

  it("answers every pull of feature/y as 3 then 4 in the order of the seed, and the closed ones as 4 then 3, newest first", async () => {
    const numbers = async (state?: "open" | "closed") =>
      (await git().pulls.forHead("feature/y", { state })).map(
        ({ number }) => number,
      );

    expect({
      any: await numbers(),
      closed: await numbers("closed"),
      open: await numbers("open"),
    }).toEqual({ any: [3, 4], closed: [4, 3], open: [] });
  });

  it("answers pull 7 by its number, and not_found for pull 99", async () => {
    expect({
      found: await git().pulls.get(7),
      missing: await refusalOf(git().pulls.get(99)),
    }).toEqual({ found: OPEN_VIEW, missing: NOT_FOUND });
  });

  it("answers no files for seeded pull 7, and not_found for pull 99", async () => {
    expect({
      found: await git().pullFiles(7),
      missing: await refusalOf(git().pullFiles(99)),
    }).toEqual({ found: { files: [] }, missing: NOT_FOUND });
  });
});

describe("the fake Lore's git login and organisation", () => {
  it("answers the stand-in App login when the seed names no login, and null when it names null", async () => {
    expect({
      default: await git(lore()).login(),
      none: await git(lore({ login: null })).login(),
      named: await git(lore({ login: "ana" })).login(),
    }).toEqual({ default: "lore[bot]", none: null, named: "ana" });
  });

  it("lists the seed's organisation entries and every seeded repo sorted by name, onboarded only for the seeded repos", async () => {
    const client = lore({
      organisation: [
        { fullName: "acme/zeta", visibility: "public" },
        { fullName: "acme/archive" },
      ],
    });

    expect(await client.projects.organisation()).toEqual({
      repositories: [
        {
          fullName: "acme/archive",
          owner: "acme",
          name: "archive",
          visibility: null,
          onboarded: false,
        },
        {
          fullName: "acme/empty",
          owner: "acme",
          name: "empty",
          visibility: "private",
          onboarded: true,
        },
        {
          fullName: "acme/payments",
          owner: "acme",
          name: "payments",
          visibility: "public",
          onboarded: true,
        },
        {
          fullName: "acme/zeta",
          owner: "acme",
          name: "zeta",
          visibility: "public",
          onboarded: false,
        },
      ],
    });
  });

  it("leaves archived repositories out of the organisation when archived false is asked, and keeps the answer shape", async () => {
    const client = lore({
      organisation: [
        { fullName: "acme/old", archived: true },
        { fullName: "acme/live", archived: false },
      ],
      repos: { "acme/shelved": { archived: true }, "acme/app": {} },
    });
    const names = async (query?: { archived?: false }) =>
      (await client.projects.organisation(query)).repositories.map(
        ({ fullName }) => fullName,
      );

    expect({
      all: await names(),
      live: await names({ archived: false }),
      shape: Object.keys(
        (await client.projects.organisation({ archived: false }))
          .repositories[0],
      ),
    }).toEqual({
      all: ["acme/app", "acme/live", "acme/old", "acme/shelved"],
      live: ["acme/app", "acme/live"],
      shape: ["fullName", "owner", "name", "visibility", "onboarded"],
    });
  });

  it("reads every git route and the organisation with a read-only token", async () => {
    const client = lore({}, ["read"]);
    const readOnly = client.project("acme/payments").git;

    expect({
      repository: (await readOnly.repository()).defaultBranch,
      login: await readOnly.login(),
      pull: (await readOnly.pulls.get(7)).number,
      organisation: (await client.projects.organisation()).repositories.length,
    }).toEqual({
      repository: "trunk",
      login: "lore[bot]",
      pull: 7,
      organisation: 2,
    });
  });

  it("refuses every git read of a repository the seed lacks as not_found", async () => {
    const absent = lore().project("acme/ghost").git;

    expect({
      repository: await refusalOf(absent.repository()),
      file: await refusalOf(absent.file("README.md")),
      pulls: await refusalOf(absent.pulls.openForHead("feature/x")),
      login: await refusalOf(absent.login()),
    }).toEqual({
      repository: NOT_FOUND,
      file: NOT_FOUND,
      pulls: NOT_FOUND,
      login: NOT_FOUND,
    });
  });
});
