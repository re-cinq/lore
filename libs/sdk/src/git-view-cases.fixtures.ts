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

const FOUR_KINDS = [
  { path: "a.ts", mode: "100644" as const, text: "a" },
  { path: "b.sh", mode: "100755" as const, base64: "Yg==" },
  { path: "vendor/x", mode: "160000" as const, sha: "abc123" },
  { path: "old.ts", delete: true as const },
];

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
    "git.compare with commits true asks for the commits of the comparison",
    (lore) => git(lore).compare("main", "lore/412", { commits: true }),
    {
      method: "GET",
      url: `${REPO}/git/compare?base=main&head=lore%2F412&commits=true`,
    },
    {
      ahead: 1,
      behind: 0,
      files: CHANGED,
      commits: [{ sha: "def456", message: "fix: retry", author: "ada" }],
    },
  ],
  [
    "git.commitInfo reads the message and parents of commit def456",
    (lore) => git(lore).commitInfo("def456"),
    { method: "GET", url: `${REPO}/git/commits/def456` },
    { sha: "def456", message: "merge it", parents: ["abc123", "fed987"] },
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
  [
    "git.createBranch posts the name and sha of lore/413",
    (lore) => git(lore).createBranch("lore/413", "abc123"),
    {
      method: "POST",
      url: `${REPO}/git/branches`,
      body: { name: "lore/413", sha: "abc123" },
    },
    { name: "lore/413", sha: "abc123" },
  ],
  [
    "git.resetBranch puts the sha with the head it expects",
    (lore) =>
      git(lore).resetBranch("lore/412", "def456", { expectedSha: "abc123" }),
    {
      method: "PUT",
      url: `${REPO}/git/branch`,
      body: { name: "lore/412", sha: "def456", expectedSha: "abc123" },
    },
    { name: "lore/412", sha: "def456" },
  ],
  [
    "git.resetBranch puts the backup tag with the head it expects",
    (lore) =>
      git(lore).resetBranch("lore/412", "def456", {
        expectedSha: "abc123",
        backupTag: "backup/412",
      }),
    {
      method: "PUT",
      url: `${REPO}/git/branch`,
      body: {
        name: "lore/412",
        sha: "def456",
        expectedSha: "abc123",
        backupTag: "backup/412",
      },
    },
    { name: "lore/412", sha: "def456" },
  ],
  [
    "git.resetBranch sends no expectedSha when none is named",
    (lore) => git(lore).resetBranch("lore/412", "def456"),
    {
      method: "PUT",
      url: `${REPO}/git/branch`,
      body: { name: "lore/412", sha: "def456" },
    },
    { name: "lore/412", sha: "def456" },
  ],
  [
    "git.commit posts the message and the four kinds of change to lore/412",
    (lore) =>
      git(lore).commit("lore/412", {
        message: "fix: retry webhooks",
        changes: FOUR_KINDS,
        expectedHeadSha: "abc123",
      }),
    {
      method: "POST",
      url: `${REPO}/git/commits`,
      body: {
        branch: "lore/412",
        message: "fix: retry webhooks",
        changes: FOUR_KINDS,
        expectedHeadSha: "abc123",
      },
    },
    { sha: "def456" },
  ],
  [
    "git.commit sends no expectedHeadSha when none is named",
    (lore) =>
      git(lore).commit("lore/412", {
        message: "docs: note",
        changes: [{ path: "a.md", mode: "100644", text: "a" }],
      }),
    {
      method: "POST",
      url: `${REPO}/git/commits`,
      body: {
        branch: "lore/412",
        message: "docs: note",
        changes: [{ path: "a.md", mode: "100644", text: "a" }],
      },
    },
    { sha: "def456" },
  ],
  [
    "git.pulls.create posts a draft pull request of lore/413 with its labels",
    (lore) =>
      git(lore).pulls.create({
        branch: "lore/413",
        title: "Retry webhooks",
        body: "Refs #413",
        base: "develop",
        draft: true,
        labels: ["lore"],
      }),
    {
      method: "POST",
      url: `${REPO}/git/pulls`,
      body: {
        branch: "lore/413",
        title: "Retry webhooks",
        body: "Refs #413",
        base: "develop",
        draft: true,
        labels: ["lore"],
      },
    },
    PULL,
  ],
  [
    "git.pulls.update patches the title and closes pull request 7",
    (lore) =>
      git(lore).pulls.update(7, { title: "Retry hooks", state: "closed" }),
    {
      method: "PATCH",
      url: `${REPO}/git/pulls/7`,
      body: { title: "Retry hooks", state: "closed" },
    },
    PULL,
  ],
];
