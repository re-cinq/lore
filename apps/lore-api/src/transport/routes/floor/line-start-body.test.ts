import { describe, expect, it } from "vitest";
import { readStart } from "./line-start-body.js";

const HOST = "ghe.example.com";
const ISSUE_URL = {
  kind: "value",
  ref: "https://ghe.example.com/acme/app/issues/3",
  by: "poller",
};

function startWith(startItems: Record<string, unknown>) {
  return {
    repo: "ghe.example.com/acme/app",
    startItems: { issue_url: ISSUE_URL, ...startItems },
  };
}

const withIssueUrl = (ref: string) => ({
  repo: "ghe.example.com/acme/app",
  startItems: { issue_url: { kind: "value", ref, by: "poller" } },
});

function verdictOf(body: unknown): string {
  const read = readStart(body, HOST);

  return "code" in read ? `${read.code} ${read.body.detail}` : "accepted";
}

const BAD_BRANCH =
  "400 Every git start item must name a branch git takes, as <host>/owner/name@branch.";
const OTHER_REPO =
  "400 Every start item that names a repository (pr_url, repo or a name ending in _repo) must name the repository the line starts on, and pr_url must be a pull request address on this GitHub host.";

describe("readStart, the branch of a git start item", () => {
  const branchOf = (branch: string) =>
    verdictOf(
      startWith({
        target: {
          kind: "git",
          ref: `ghe.example.com/acme/app@${branch}`,
          by: "poller",
        },
      }),
    );

  it.each([
    ["an empty branch", ""],
    ["a leading space", " main"],
    ["a space inside", "ma in"],
    ["a trailing newline", "main\n"],
    ["a tab", "ma\tin"],
    ["a control character", "ma\u0007in"],
    ["a delete character", "ma\u007fin"],
    ["a leading dash", "-main"],
    ["two dots", "a..b"],
    ["a tilde", "a~1"],
    ["a caret", "a^"],
    ["a colon", "a:b"],
    ["a question mark", "a?"],
    ["an asterisk", "a*"],
    ["an open bracket", "a[b"],
    ["a backslash", "a\\b"],
    ["a trailing slash", "feature/"],
    ["a trailing .lock", "feature.lock"],
    ["a leading slash", "/feature"],
    ["two slashes", "feature//one"],
    ["a trailing dot", "feature."],
    ["a part that starts with a dot", "feature/.one"],
    ["@{", "main@{1}"],
    ["the lone @", "@"],
    ["the name HEAD", "HEAD"],
    ["a name starting with refs/", "refs/heads/main"],
    ["256 characters", "b".repeat(256)],
  ])("refuses 400 invalid_body for a branch with %s", (_, branch) => {
    expect(branchOf(branch)).toBe(BAD_BRANCH);
  });

  it.each([
    ["a plain name", "main"],
    ["a path", "feature/One"],
    ["a later @", "feature@v2"],
    ["dots and dashes", "release-1.2_rc"],
    ["255 characters", "b".repeat(255)],
  ])("accepts a branch with %s", (_, branch) => {
    expect(branchOf(branch)).toBe("accepted");
  });
});

describe("readStart, the repositories value start items name", () => {
  const value = (ref: string) => ({ kind: "value", ref, by: "poller" });

  it.each([
    [
      "a pr_url of another repository",
      { pr_url: value("https://ghe.example.com/acme/other/pull/7") },
    ],
    [
      "a pr_url on another host",
      { pr_url: value("https://github.com/acme/app/pull/7") },
    ],
    [
      "a pr_url on a host that ends in this one",
      { pr_url: value("https://xghe.example.com/acme/app/pull/7") },
    ],
    [
      "a pr_url that is an issue address",
      { pr_url: value("https://ghe.example.com/acme/app/issues/7") },
    ],
    ["a pr_url that is no address", { pr_url: value("not a url") }],
    [
      "a pr_url whose scheme and host are in capitals, which Lore's stations do not read",
      { pr_url: value("HTTPS://GHE.Example.com/acme/app/pull/7") },
    ],
    ["an empty pr_url", { pr_url: value("") }],
    ["a repo value of another repository", { repo: value("acme/other") }],
    [
      "a repo value with the host before it",
      { repo: value("ghe.example.com/acme/app") },
    ],
    [
      "a *_repo value of another repository",
      { release_repo: value("acme/other") },
    ],
    ["a *_repo value of another owner", { changelog_repo: value("other/app") }],
  ])("refuses 400 invalid_body for %s", (_, startItems) => {
    expect(verdictOf(startWith(startItems))).toBe(OTHER_REPO);
  });

  it.each([
    [
      "a pr_url of this repository with its owner and name in another letter case",
      { pr_url: value("https://ghe.example.com/Acme/App/pull/7") },
    ],
    ["a repo value of this repository", { repo: value("Acme/App") }],
    ["a *_repo value of this repository", { release_repo: value("acme/app") }],
    [
      "a value whose name only contains repo",
      { reporter: value("acme/other") },
    ],
    [
      "a file item named pr_url",
      { pr_url: { kind: "file", ref: "blob-1", by: "poller" } },
    ],
  ])("accepts %s", (_, startItems) => {
    expect(verdictOf(startWith(startItems))).toBe("accepted");
  });
});

describe("readStart, the issue_url", () => {
  it("reads the scheme and host of issue_url in any letter case, as the issue of the checked repository", () => {
    const read = readStart(
      withIssueUrl("HTTPS://GHE.Example.com/Acme/App/issues/7"),
      HOST,
    );

    expect(
      "code" in read ? read : { repo: read.repo, issue: read.issue },
    ).toEqual({
      repo: "acme/app",
      issue: 7,
    });
  });

  it.each([
    "https://user@ghe.example.com/acme/app/issues/7",
    "https://ghe.example.com:8443/acme/app/issues/7",
    "https://ghe.example.com.evil.io/acme/app/issues/7",
    "http://ghe.example.com/acme/app/issues/7",
  ])("still refuses 400 invalid_body for the look-alike %s", (ref) => {
    expect(verdictOf(withIssueUrl(ref))).toBe(
      "400 The start items must carry an issue_url value naming an issue or pull request on this GitHub host, or a comment on one by its #issuecomment-<id> link.",
    );
  });
});

describe("readStart, a comment the issue_url names", () => {
  it("reads https://ghe.example.com/acme/app/issues/7#issuecomment-901 as issue 7 and comment 901, keeping its link", () => {
    const ref = "https://ghe.example.com/acme/app/issues/7#issuecomment-901";
    const read = readStart(withIssueUrl(ref), HOST);

    expect(
      "code" in read ? read : { issue: read.issue, comment: read.comment },
    ).toEqual({ issue: 7, comment: { id: 901, url: ref } });
  });

  it("reads an issue_url with no fragment as naming no comment", () => {
    const read = readStart(withIssueUrl(ISSUE_URL.ref), HOST);

    expect("comment" in read && read.comment).toBeNull();
  });

  it.each([
    "https://ghe.example.com/acme/app/issues/7#issue-901",
    "https://ghe.example.com/acme/app/issues/7#issuecomment-",
    "https://ghe.example.com/acme/app/issues/7#issuecomment-0901",
    "https://ghe.example.com/acme/app/issues/7#issuecomment-901#issuecomment-902",
    "https://ghe.example.com/acme/app/pull/7#discussion_r901",
    "https://ghe.example.com/acme/app/issues/7#issuecomment-1234567890123456",
  ])("refuses 400 invalid_body for the fragment of %s", (ref) => {
    expect(verdictOf(withIssueUrl(ref))).toBe(
      "400 The start items must carry an issue_url value naming an issue or pull request on this GitHub host, or a comment on one by its #issuecomment-<id> link.",
    );
  });
});

describe("readStart, the kind of a start item", () => {
  it("refuses a start item of kind blob, one with no by and one with a numeric sha, naming the kinds it takes", () => {
    const refusal =
      "400 The body must name a repo and start items of kind value, file or git.";

    expect([
      verdictOf(startWith({ notes: { kind: "blob", ref: "x", by: "poller" } })),
      verdictOf(startWith({ notes: { kind: "value", ref: "x" } })),
      verdictOf(
        startWith({ notes: { kind: "value", ref: "x", by: "poller", sha: 7 } }),
      ),
    ]).toEqual([refusal, refusal, refusal]);
  });

  it("passes the floor only the kind, ref, by and sha of an item, dropping a field it does not know", () => {
    const read = readStart(
      startWith({
        notes: { kind: "value", ref: "x", by: "poller", note: "y" },
      }),
      HOST,
    );

    expect("starting" in read && read.starting.startItems.notes).toEqual({
      kind: "value",
      ref: "x",
      by: "poller",
    });
  });
});
