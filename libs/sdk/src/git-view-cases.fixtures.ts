// The calls a station service makes to read a repository's git data: its facts, files, branches, commits, checks and pull requests.

import type { LoreClient } from "./lore-client.js";
import type { ViewCase } from "./repo-view-cases.fixtures.js";

const REPO = "/api/repos/acme/payments";
const git = (lore: LoreClient) => lore.project("acme/payments").git;
const CHANGED = [{ filename: "src/webhooks.ts", status: "modified" }];

/** A pull request as lore-api's git routes answer it. */
export const PULL = {
  number: 7,
  title: "Retry webhooks",
  state: "open",
  branch: "lore/412",
  baseBranch: "main",
  headSha: "abc123",
  draft: false,
  url: "https://github.com/acme/payments/pull/7",
  author: "lore[bot]",
  body: null,
  createdAt: "2026-12-04T10:00:00.000Z",
  mergedAt: null,
  closedAt: null,
  labels: [],
};

export const GIT_VIEW_CASES: ViewCase[] = [
  [
    "git.repository reads the default branch and visibility",
    (lore) => git(lore).repository(),
    { method: "GET", url: `${REPO}/git` },
    { defaultBranch: "main", visibility: "private" },
  ],
  [
    "git.file reads a file at a named ref",
    (lore) => git(lore).file("README.md", { ref: "main" }),
    { method: "GET", url: `${REPO}/git/file?path=README.md&ref=main` },
    { path: "README.md", ref: "main", text: "# Payments" },
  ],
  [
    "git.file asks for no ref when none is named",
    (lore) => git(lore).file("README.md"),
    { method: "GET", url: `${REPO}/git/file?path=README.md` },
    { path: "README.md", ref: "main", text: "# Payments" },
  ],
  [
    "git.branch reads the sha of lore/412",
    (lore) => git(lore).branch("lore/412"),
    { method: "GET", url: `${REPO}/git/branch?name=lore%2F412` },
    { name: "lore/412", sha: "abc123" },
  ],
  [
    "git.compare reads how far lore/412 is from main",
    (lore) => git(lore).compare("main", "lore/412"),
    { method: "GET", url: `${REPO}/git/compare?base=main&head=lore%2F412` },
    { ahead: 2, behind: 0, files: CHANGED },
  ],
  [
    "git.commits asks for the commits of a ref, cut to a limit",
    (lore) => git(lore).commits({ ref: "main", limit: 5 }),
    { method: "GET", url: `${REPO}/git/commits?ref=main&limit=5` },
    {
      commits: [
        {
          sha: "def456",
          message: "fix: dedupe webhooks",
          date: "2026-12-04T10:00:00.000Z",
        },
      ],
    },
  ],
  [
    "git.commitFiles reads the files a commit changed",
    (lore) => git(lore).commitFiles("def456"),
    { method: "GET", url: `${REPO}/git/commits/def456/files` },
    { files: CHANGED },
  ],
  [
    "git.pullFiles reads the files pull request 7 changed",
    (lore) => git(lore).pullFiles(7),
    { method: "GET", url: `${REPO}/pulls/7/files` },
    {
      files: [
        {
          filename: "src/webhooks.ts",
          status: "modified",
          additions: 4,
          deletions: 1,
          patch: null,
        },
      ],
    },
  ],
  [
    "git.checks reads the check runs and statuses of a ref",
    (lore) => git(lore).checks("abc123"),
    { method: "GET", url: `${REPO}/git/checks?ref=abc123` },
    {
      checkRuns: [
        {
          id: 11,
          name: "test",
          status: "completed",
          conclusion: "success",
          app: "github-actions",
        },
      ],
      statuses: [],
    },
  ],
  [
    "git.pulls.get reads pull request 7",
    (lore) => git(lore).pulls.get(7),
    { method: "GET", url: `${REPO}/git/pulls/7` },
    PULL,
  ],
];
