import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  RunView,
  StartRun,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import type { IssueCommentFacts } from "@re-cinq/lore-shared/project/lib/github-port.js";
import {
  handleLineStart,
  type LineStartAudit,
  type LineStartDeps,
} from "./line-start.js";

const TOKEN = "line-start-token";
const LINE = "implementation-loop";
const COMMENT_URL =
  "https://ghe.example.com/acme/app/issues/3#issuecomment-901";
const ISSUE_AUTHOR = 1111;
const APPROVER = 4242;

const BODY = {
  repo: "ghe.example.com/acme/app",
  startItems: {
    issue_url: { kind: "value", ref: COMMENT_URL, by: "poller" },
    ticket_id: { kind: "value", ref: "3", by: "poller" },
  },
};

const COMMENT: IssueCommentFacts = {
  issue: 3,
  authorId: APPROVER,
  authorLogin: "ada",
  authorIsBot: false,
  createdAt: "2026-12-17T09:00:00Z",
  edited: false,
  url: COMMENT_URL,
};

const RUN: RunView = {
  id: "run-1",
  lineId: LINE,
  lineHash: "hash-1",
  repo: "ghe.example.com/acme/app",
  subjectKey: "issue:3",
  startItems: {},
  createdAt: "2026-12-18T10:00:00.000Z",
  outcome: null,
  reason: null,
  finishedAt: null,
};

interface Seen {
  started: [string, StartRun][];
  audits: LineStartAudit[];
  notices: [string, string][];
  steps: string[];
}

function scene(overrides: Partial<LineStartDeps> = {}, body: unknown = BODY) {
  const seen: Seen = { started: [], audits: [], notices: [], steps: [] };
  const deps: LineStartDeps = {
    tokens: [TOKEN],
    repos: ["acme/app"],
    lineOwners: async () => ({ listed: [], otherScopes: [], ownVersions: [] }),
    shippedLines: async () => new Set([LINE]),
    packLines: async () => new Set([LINE]),
    floorConfigured: true,
    isOnboarded: async () => true,
    repoRecord: async () => ({ githubId: 77, settings: {} }),
    starterOf: async () => ({ open: true, githubId: ISSUE_AUTHOR }),
    permissionOf: async (_repo, userId) =>
      userId === APPROVER ? "write" : "read",
    isLoreApp: async () => false,
    commentOf: async () => COMMENT,
    commentDays: 14,
    now: () => new Date("2026-12-18T12:00:00Z"),
    notice: async (repo, issue, body) => {
      seen.notices.push([`${repo}#${issue}`, body]);
      seen.steps.push("notice");
    },
    start: async (lineId, starting) => {
      seen.started.push([lineId, starting]);
      seen.steps.push("start");

      return { run: RUN, joined: false };
    },
    runStart: async () => null,
    audit: async (entry) => {
      seen.audits.push(entry);
      seen.steps.push("audit");
    },
    ...overrides,
  };
  const start = (lineId = LINE) => handleLineStart(deps, TOKEN, lineId, body);

  return { start, seen };
}

const titleOf = (answer: { body: unknown }) =>
  (answer.body as { title?: string }).title;

describe("handleLineStart, a start from an issue comment", () => {
  beforeEach(() => {
    vi.stubEnv("GITHUB_HOST", "ghe.example.com");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("starts the pack's implementation-loop as event:4242, the comment's author, audits the comment's link, then writes a notice on issue 3", async () => {
    const { start, seen } = scene();

    expect({ answer: (await start()).code, ...seen }).toEqual({
      answer: 200,
      steps: ["start", "audit", "notice"],
      started: [
        [
          LINE,
          {
            repo: "ghe.example.com/acme/app",
            startItems: {
              ...BODY.startItems,
              started_by: { kind: "value", ref: "event:4242", by: "lore" },
            },
          },
        ],
      ],
      audits: [
        {
          repo: "acme/app",
          line: LINE,
          issue: 3,
          starterGithubId: APPROVER,
          runId: "run-1",
          comment: COMMENT_URL,
        },
      ],
      notices: [
        [
          "acme/app#3",
          `Lore started run \`run-1\` of line \`${LINE}\` as the author of ${COMMENT_URL}.`,
        ],
      ],
    });
  });

  it("refuses 403 line_not_allowed for 00-request-intake, a line the pack does not supply, before reading the comment", async () => {
    const commentOf = vi.fn(async () => COMMENT);
    const { start, seen } = scene({ commentOf });
    const answer = await start("00-request-intake");

    expect({
      answer: [answer.code, titleOf(answer)],
      commentRead: commentOf.mock.calls.length,
      started: seen.started,
    }).toEqual({
      answer: [403, "line_not_allowed"],
      commentRead: 0,
      started: [],
    });
  });

  it("refuses 404 comment_not_found, 403 comment_edited, 403 comment_stale and 404 comment_not_found for a comment on issue 4, starting nothing", async () => {
    const answers = await Promise.all(
      [
        null,
        { ...COMMENT, edited: true },
        { ...COMMENT, createdAt: "2026-12-01T09:00:00Z" },
        { ...COMMENT, issue: 4 },
      ].map(async (comment) => {
        const { start, seen } = scene({ commentOf: async () => comment });
        const answer = await start();

        return [answer.code, titleOf(answer), seen.started, seen.notices];
      }),
    );

    expect(answers).toEqual([
      [404, "comment_not_found", [], []],
      [403, "comment_edited", [], []],
      [403, "comment_stale", [], []],
      [404, "comment_not_found", [], []],
    ]);
  });

  it("refuses 403 starter_below_write when the comment's author cannot write, though the issue's author could not either", async () => {
    const { start, seen } = scene({ permissionOf: async () => "read" });
    const answer = await start();

    expect(seen.started).toEqual([]);
    expect(answer).toEqual({
      code: 403,
      body: {
        type: "about:blank",
        title: "starter_below_write",
        status: 403,
        detail: "The comment's author has no write access to the repository.",
      },
    });
  });

  it("refuses 403 issue_closed for a comment on a closed issue, reading no comment", async () => {
    const commentOf = vi.fn(async () => COMMENT);
    const { start, seen } = scene({
      commentOf,
      starterOf: async () => ({ open: false, githubId: ISSUE_AUTHOR }),
    });

    const answer = await start();

    expect([
      answer.code,
      titleOf(answer),
      commentOf.mock.calls.length,
      seen.started,
    ]).toEqual([403, "issue_closed", 0, []]);
  });

  it("answers 503 github_unavailable when GitHub cannot be read for the comment", async () => {
    const { start, seen } = scene({
      commentOf: () => Promise.reject(new Error("GitHub answered 502")),
    });
    const answer = await start();

    expect([answer.code, titleOf(answer), seen.started]).toEqual([
      503,
      "github_unavailable",
      [],
    ]);
  });

  it("writes no notice for a run the floor joined, and logs a notice GitHub refuses while still answering 200", async () => {
    const joined = scene({
      start: async () => ({ run: RUN, joined: true }),
      runStart: async () => ({}) as never,
    });
    const failing = scene({
      notice: () => Promise.reject(new Error("GitHub answered 502")),
    });

    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    expect([
      (await joined.start()).code,
      joined.seen.notices,
      (await failing.start()).code,
      logged.mock.calls.map(([line]) => line),
    ]).toEqual([
      200,
      [],
      200,
      [
        "[line-start] run run-1 started, but its notice on acme/app#3 could not be written",
      ],
    ]);
  });

  it("refuses 403 starter_below_write when the comment's author is Lore's own App", async () => {
    const { start, seen } = scene({
      isLoreApp: async (_repo, id) => id === APPROVER,
    });
    const answer = await start();

    expect(seen.started).toEqual([]);
    expect(answer).toEqual({
      code: 403,
      body: {
        type: "about:blank",
        title: "starter_below_write",
        status: 403,
        detail:
          "The comment was written by Lore's own App, which starts no line for an outside service.",
      },
    });
  });

  it("starts the line as event:4242, a comment author below write, where the repository's review_below_write is on", async () => {
    const { start, seen } = scene({
      permissionOf: async () => "read",
      repoRecord: async () => ({
        githubId: 77,
        settings: { review_below_write: true },
      }),
    });

    expect([
      (await start()).code,
      seen.started.map(([, starting]) => starting.startItems.started_by?.ref),
    ]).toEqual([200, ["event:4242"]]);
  });

  it("starts as the author of a comment on pull request 3's conversation, ghe.example.com/acme/app/pull/3#issuecomment-901", async () => {
    const pullComment =
      "https://ghe.example.com/acme/app/pull/3#issuecomment-901";
    const { start, seen } = scene(
      {},
      {
        ...BODY,
        startItems: {
          ...BODY.startItems,
          issue_url: { kind: "value", ref: pullComment, by: "poller" },
        },
      },
    );

    expect([(await start()).code, seen.audits[0]?.comment]).toEqual([
      200,
      pullComment,
    ]);
  });
});
