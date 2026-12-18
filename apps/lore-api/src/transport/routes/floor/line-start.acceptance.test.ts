import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FloorProblem,
  type RunView,
  type StartRun,
  type StartedRun,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import { configuredTokens } from "./git-credential-deps.js";
import {
  handleLineStart,
  type IssueStarter,
  type LineStartAudit,
  type LineStartDeps,
  type LineStartResult,
} from "./line-start.js";

const NO_OWNERS = { listed: [], otherScopes: [], ownVersions: [] };

const TOKEN = "line-start-token";
const LINE = "00-request-intake";
const BODY = {
  repo: "ghe.example.com/acme/app",
  startItems: {
    issue_url: {
      kind: "value",
      ref: "https://ghe.example.com/Acme/App/issues/3",
      by: "poller",
    },
    ticket_id: { kind: "value", ref: "CE-1", by: "poller" },
  },
};

const RUN: RunView = {
  id: "run-1",
  lineId: LINE,
  lineHash: "hash-1",
  repo: "ghe.example.com/acme/app",
  subjectKey: "issue:3",
  startItems: {},
  createdAt: "2026-12-03T10:00:00.000Z",
  outcome: null,
  reason: null,
  finishedAt: null,
};

const STARTED: LineStartResult = {
  code: 200,
  body: { run: RUN, joined: false },
};

const AUDITED: LineStartAudit = {
  repo: "acme/app",
  line: LINE,
  issue: 3,
  starterGithubId: 4242,
  runId: "run-1",
};

interface Asked {
  started: [string, StartRun][];
  audits: LineStartAudit[];
  onboardedAsked: string[];
  starterAsked: string[];
  notices: [string, string][];
}

function depsWith(overrides: Partial<LineStartDeps>): LineStartDeps & Asked {
  const asked: Asked = {
    started: [],
    audits: [],
    onboardedAsked: [],
    starterAsked: [],
    notices: [],
  };

  return {
    ...asked,
    tokens: [TOKEN],
    repos: ["acme/app"],
    lineOwners: async () => NO_OWNERS,
    shippedLines: async () => new Set(["implementation-loop"]),
    packLines: async () => new Set<string>(),
    floorConfigured: true,
    isOnboarded: async (repo) => {
      asked.onboardedAsked.push(repo);

      return true;
    },
    repoRecord: async () => ({ githubId: 77, settings: {} }),
    starterOf: async (repo, issue) => {
      asked.starterAsked.push(`${repo}#${issue}`);

      return { open: true, githubId: 4242 };
    },
    permissionOf: async () => "write",
    isLoreApp: async () => false,
    commentOf: async () => null,
    commentDays: 14,
    now: () => new Date("2026-12-18T12:00:00Z"),
    notice: async (repo, issue, body) => {
      asked.notices.push([`${repo}#${issue}`, body]);
    },
    start: async (lineId, starting) => {
      asked.started.push([lineId, starting]);

      return { run: RUN, joined: false };
    },
    runStart: async () => null,
    audit: async (entry) => {
      asked.audits.push(entry);
    },
    ...overrides,
  };
}

interface Attempt {
  deps?: Partial<LineStartDeps>;
  bearer?: string;
  lineId?: string;
  body?: unknown;
}

async function attemptsOf(attempts: Attempt[]) {
  const results: LineStartResult[] = [];
  const started: [string, StartRun][] = [];
  const audits: LineStartAudit[] = [];

  for (const attempt of attempts) {
    const deps = depsWith(attempt.deps ?? {});

    results.push(
      await handleLineStart(
        deps,
        attempt.bearer ?? TOKEN,
        attempt.lineId ?? LINE,
        attempt.body ?? BODY,
      ),
    );
    started.push(...deps.started);
    audits.push(...deps.audits);
  }

  return { results, started, audits };
}

function refused(status: number, title: string, detail: string) {
  return { code: status, body: { type: "about:blank", title, status, detail } };
}

function startedBy(githubId: number) {
  return {
    started_by: { kind: "value", ref: `event:${githubId}`, by: "lore" },
  };
}

function withIssueUrl(ref: string) {
  return {
    ...BODY,
    startItems: {
      ...BODY.startItems,
      issue_url: { kind: "value", ref, by: "poller" },
    },
  };
}

function withGitItem(ref: string) {
  return {
    ...BODY,
    startItems: {
      ...BODY.startItems,
      source: { kind: "git", ref, by: "poller" },
    },
  };
}

const NO_ISSUE_URL =
  "The start items must carry an issue_url value naming an issue or pull request on this GitHub host, or a comment on one by its #issuecomment-<id> link.";
const BELOW_WRITE = refused(
  403,
  "starter_below_write",
  "The issue's author has no write access to the repository.",
);

describe("handleLineStart, a line start an outside service asks for", () => {
  beforeEach(() => {
    vi.stubEnv("GITHUB_HOST", "ghe.example.com");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("starts the line with started_by event:<author id> beside the caller's items, audits it and answers the floor's StartedRun", async () => {
    expect(await attemptsOf([{}])).toEqual({
      results: [STARTED],
      started: [
        [
          LINE,
          {
            repo: BODY.repo,
            startItems: { ...BODY.startItems, ...startedBy(4242) },
          },
        ],
      ],
      audits: [AUDITED],
    });
  });

  it("refuses 401 unauthorized for a wrong, empty or missing bearer, also while no token is configured", async () => {
    const attempts = await attemptsOf([
      { bearer: "wrong-token" },
      { bearer: "" },
      { deps: { tokens: [] }, bearer: "" },
      { deps: { tokens: [] }, bearer: TOKEN },
    ]);

    expect(attempts).toEqual({
      results: Array(4).fill(
        refused(
          401,
          "unauthorized",
          "The bearer is not a line-start token this deployment accepts.",
        ),
      ),
      started: [],
      audits: [],
    });
  });

  it("accepts either token of ' old , new\\n' during a rotation", async () => {
    const tokens = configuredTokens(" old , new\n");

    const attempts = await attemptsOf([
      { deps: { tokens }, bearer: "old" },
      { deps: { tokens }, bearer: "new" },
    ]);

    expect(attempts.results).toEqual([STARTED, STARTED]);
  });

  it("refuses 400 invalid_body for no repo, no issue_url, an issue_url on another host or of another repository, or a started_by item", async () => {
    const attempts = await attemptsOf([
      { body: { startItems: BODY.startItems } },
      { body: { ...BODY, repo: "gitlab.com/acme/app" } },
      { body: { ...BODY, repo: "xghe.example.com/acme/app" } },
      {
        body: { ...BODY, startItems: { ticket_id: BODY.startItems.ticket_id } },
      },
      { body: withIssueUrl("https://github.com/acme/app/issues/3") },
      { body: withIssueUrl("https://ghe.example.com/acme/other/issues/3") },
      {
        body: { ...BODY, startItems: { ...BODY.startItems, ...startedBy(1) } },
      },
    ]);

    expect(attempts).toEqual({
      results: [
        "The body must name a repo and start items of kind value, file or git.",
        "The repo must name a repository on this GitHub host as <host>/owner/name.",
        "The repo must name a repository on this GitHub host as <host>/owner/name.",
        NO_ISSUE_URL,
        NO_ISSUE_URL,
        "The issue_url names a repository other than the repo the line starts on.",
        "The start items may not name started_by: Lore takes the starter from the issue's author.",
      ].map((detail) => refused(400, "invalid_body", detail)),
      started: [],
      audits: [],
    });
  });

  it("takes repo as https://<host>/owner/name, and matches repo, issue_url and the list without regard to case", async () => {
    const body = {
      repo: "https://GHE.example.com/ACME/App",
      startItems: {
        ...BODY.startItems,
        issue_url: {
          kind: "value",
          ref: "https://ghe.example.com/acme/APP/issues/3",
          by: "poller",
        },
      },
    };
    const deps = depsWith({});

    const result = await handleLineStart(deps, TOKEN, LINE, body);

    expect({
      result,
      started: deps.started,
      audits: deps.audits,
      onboardedAsked: deps.onboardedAsked,
      starterAsked: deps.starterAsked,
    }).toEqual({
      result: STARTED,
      started: [
        [
          LINE,
          {
            repo: "ghe.example.com/acme/app",
            startItems: { ...body.startItems, ...startedBy(4242) },
          },
        ],
      ],
      audits: [AUDITED],
      onboardedAsked: ["acme/app"],
      starterAsked: ["acme/app#3"],
    });
  });

  it("refuses 403 repo_not_allowed for a repository off the list, and every start while the list is empty", async () => {
    const attempts = await attemptsOf([
      { deps: { repos: ["acme/other"] } },
      { deps: { repos: [] } },
    ]);

    expect(attempts).toEqual({
      results: Array(2).fill(
        refused(
          403,
          "repo_not_allowed",
          "The repository is not on the list of repositories an outside service may start lines on.",
        ),
      ),
      started: [],
      audits: [],
    });
  });

  it("refuses 404 repo_not_onboarded, 403 line_not_allowed for a shipped line, 404 issue_not_found and 403 issue_closed", async () => {
    const attempts = await attemptsOf([
      { deps: { isOnboarded: async () => false } },
      { lineId: "implementation-loop" },
      { deps: { starterOf: async () => null } },
      {
        deps: { starterOf: async () => ({ open: false, githubId: 4242 }) },
      },
    ]);

    expect(attempts).toEqual({
      results: [
        refused(
          404,
          "repo_not_onboarded",
          "The repository is not onboarded to Lore.",
        ),
        refused(
          403,
          "line_not_allowed",
          "The line is one Lore ships, which an outside service may not start.",
        ),
        refused(
          404,
          "issue_not_found",
          "GitHub has no issue or pull request of that number on the repository.",
        ),
        refused(403, "issue_closed", "The issue or pull request is closed."),
      ],
      started: [],
      audits: [],
    });
  });

  it("accepts a pull request address and takes the pull request's author", async () => {
    const authors: Record<number, IssueStarter> = {
      3: { open: true, githubId: 4242 },
      7: { open: true, githubId: 707 },
    };
    const body = withIssueUrl("https://ghe.example.com/acme/app/pull/7");

    const attempts = await attemptsOf([
      {
        deps: { starterOf: async (_repo, issue) => authors[issue] ?? null },
        body,
      },
    ]);

    expect(attempts).toEqual({
      results: [STARTED],
      started: [
        [
          LINE,
          {
            repo: BODY.repo,
            startItems: { ...body.startItems, ...startedBy(707) },
          },
        ],
      ],
      audits: [{ ...AUDITED, issue: 7, starterGithubId: 707 }],
    });
  });

  it("refuses 403 starter_below_write for an author with no id, for Lore's own App, and for an author below write", async () => {
    const attempts = await attemptsOf([
      { deps: { starterOf: async () => ({ open: true, githubId: null }) } },
      { deps: { isLoreApp: async (_repo, id) => id === 4242 } },
      { deps: { permissionOf: async () => "triage" } },
      {
        deps: {
          permissionOf: async () => "read",
          repoRecord: async () => null,
        },
      },
    ]);

    expect(attempts).toEqual({
      results: [
        refused(
          403,
          "starter_below_write",
          "The issue's author has no GitHub id to check access for.",
        ),
        refused(
          403,
          "starter_below_write",
          "The issue was opened by Lore's own App, which starts no line for an outside service.",
        ),
        BELOW_WRITE,
        BELOW_WRITE,
      ],
      started: [],
      audits: [],
    });
  });

  it("starts for an author below write where the repository's review_below_write is on", async () => {
    const attempts = await attemptsOf([
      {
        deps: {
          permissionOf: async () => "read",
          repoRecord: async () => ({
            githubId: 77,
            settings: JSON.stringify({ review_below_write: true }),
          }),
        },
      },
    ]);

    expect({ results: attempts.results, audits: attempts.audits }).toEqual({
      results: [STARTED],
      audits: [AUDITED],
    });
  });

  it("refuses 409 run_not_recorded when the floor joined a run with no recorded start, and answers a joined run that has one", async () => {
    const joined: StartedRun = { run: RUN, joined: true };
    const unrecorded = await attemptsOf([
      { deps: { start: async () => joined } },
    ]);
    const recorded = await attemptsOf([
      {
        deps: {
          start: async () => joined,
          runStart: async (runId) =>
            runId === "run-1"
              ? { startKind: "event", actorGithubId: 1, githubRepoId: 77 }
              : null,
        },
      },
    ]);

    expect({
      results: unrecorded.results,
      audits: unrecorded.audits,
    }).toEqual({
      results: [
        refused(
          409,
          "run_not_recorded",
          "The floor joined an open run that Lore holds no recorded start of.",
        ),
      ],
      audits: [],
    });
    expect({ results: recorded.results, audits: recorded.audits }).toEqual({
      results: [{ code: 200, body: joined }],
      audits: [AUDITED],
    });
  });

  it("answers 503 github_unavailable and starts nothing when the issue, the level or Lore's App cannot be read", async () => {
    const down = async (): Promise<never> => {
      throw new Error("GitHub answered 502");
    };

    const attempts = await attemptsOf([
      { deps: { starterOf: down } },
      { deps: { permissionOf: down } },
      { deps: { isLoreApp: down } },
    ]);

    expect(attempts).toEqual({
      results: Array(3).fill(
        refused(
          503,
          "github_unavailable",
          "GitHub could not be read to decide who starts the line.",
        ),
      ),
      started: [],
      audits: [],
    });
  });

  it("passes a floor refusal back with the floor's status, title and detail", async () => {
    const refusal = new FloorProblem(
      {
        type: "about:blank",
        title: "line_not_found",
        status: 404,
        detail: "No line 00-request-intake.",
      },
      { method: "POST", path: `/lines/${LINE}/runs` },
    );

    const attempts = await attemptsOf([
      { deps: { start: () => Promise.reject(refusal) } },
    ]);

    expect(attempts).toEqual({
      results: [refused(404, "line_not_found", "No line 00-request-intake.")],
      started: [],
      audits: [],
    });
  });

  it("refuses 400 invalid_body for a body that names an entry or a line hash, starting and auditing nothing", async () => {
    const attempts = await attemptsOf([
      { body: { ...BODY, entry: "intake" } },
      { body: { ...BODY, lineHash: "hash-0" } },
    ]);

    expect(attempts).toEqual({
      results: Array(2).fill(
        refused(
          400,
          "invalid_body",
          "An outside start always begins at the line's entry on its latest version, so the body may not name entry or lineHash.",
        ),
      ),
      started: [],
      audits: [],
    });
  });

  it("throws the floor's 401 or 403 on rather than relay the floor refusing Lore's own token, auditing nothing", async () => {
    const audits: LineStartAudit[] = [];

    for (const status of [401, 403]) {
      const refusal = new FloorProblem(
        { type: "about:blank", title: "forbidden", status },
        { method: "POST", path: `/assembly-lines/${LINE}/start` },
      );
      const deps = depsWith({ start: () => Promise.reject(refusal) });

      await expect(handleLineStart(deps, TOKEN, LINE, BODY)).rejects.toBe(
        refusal,
      );
      audits.push(...deps.audits);
    }

    expect(audits).toEqual([]);
  });

  it("throws a failure to read Lore's own lines on, starting nothing", async () => {
    const deps = depsWith({
      shippedLines: () =>
        Promise.reject(new Error("floor-pipelines is missing")),
    });

    await expect(handleLineStart(deps, TOKEN, LINE, BODY)).rejects.toThrow(
      "floor-pipelines is missing",
    );
    expect(deps.started).toEqual([]);
  });

  it("throws any other failure of the floor start on, auditing nothing", async () => {
    const deps = depsWith({
      start: () => Promise.reject(new TypeError("fetch failed")),
    });

    await expect(handleLineStart(deps, TOKEN, LINE, BODY)).rejects.toThrow(
      "fetch failed",
    );
    expect(deps.audits).toEqual([]);
  });

  it("refuses 400 invalid_body for a started_by item in any letter case", async () => {
    const attempts = await attemptsOf(
      ["Started_By", "STARTED_BY"].map((key) => ({
        body: {
          ...BODY,
          startItems: {
            ...BODY.startItems,
            [key]: { kind: "value", ref: "event:1", by: "poller" },
          },
        },
      })),
    );

    expect(attempts).toEqual({
      results: Array(2).fill(
        refused(
          400,
          "invalid_body",
          "The start items may not name started_by: Lore takes the starter from the issue's author.",
        ),
      ),
      started: [],
      audits: [],
    });
  });

  it("refuses 400 invalid_body for a git item of another repository or with an unparseable ref", async () => {
    const attempts = await attemptsOf([
      { body: withGitItem("ghe.example.com/acme/other@main") },
      { body: withGitItem("github.com/acme/app@main") },
      { body: withGitItem("xghe.example.com/acme/app@main") },
      { body: withGitItem("ghe.example.com/acme/app") },
      { body: withGitItem("@main") },
    ]);

    expect(attempts).toEqual({
      results: Array(5).fill(
        refused(
          400,
          "invalid_body",
          "Every git start item must name the repository the line starts on.",
        ),
      ),
      started: [],
      audits: [],
    });
  });

  it("accepts a git item of the same repository in another letter case and as https://<host>/owner/name@branch", async () => {
    const attempts = await attemptsOf([
      { body: withGitItem("ghe.example.com/ACME/App@feature/One") },
      { body: withGitItem("https://GHE.example.com/acme/app@main") },
    ]);

    expect(attempts.results).toEqual([STARTED, STARTED]);
  });

  it("refuses 403 line_not_allowed for a line id that is not lowercase letters, digits and dashes", async () => {
    const attempts = await attemptsOf(
      [
        "x/../implementation-loop",
        "implementation-loop/",
        "Implementation-Loop",
        "x/%2e%2e/implementation-loop",
        "..",
        "",
        " 00-request-intake",
        "00-request-intake ",
      ].map((lineId) => ({ lineId })),
    );

    expect(attempts).toEqual({
      results: Array(8).fill(
        refused(
          403,
          "line_not_allowed",
          "The line id must be lowercase letters, digits and dashes.",
        ),
      ),
      started: [],
      audits: [],
    });
  });

  it("starts implementation-loop, a shipped line the organisation pack replaced, under its own id", async () => {
    const attempts = await attemptsOf([
      {
        deps: { packLines: async () => new Set(["implementation-loop"]) },
        lineId: "implementation-loop",
      },
    ]);

    expect({
      results: attempts.results,
      lines: attempts.started.map(([lineId]) => lineId),
      audited: attempts.audits.map(({ line }) => line),
    }).toEqual({
      results: [STARTED],
      lines: ["implementation-loop"],
      audited: ["implementation-loop"],
    });
  });

  it("refuses 403 line_not_allowed for implementation-loop while the organisation pack replaces only code-review", async () => {
    const attempts = await attemptsOf([
      {
        deps: { packLines: async () => new Set(["code-review"]) },
        lineId: "implementation-loop",
      },
    ]);

    expect(attempts).toEqual({
      results: [
        refused(
          403,
          "line_not_allowed",
          "The line is one Lore ships, which an outside service may not start.",
        ),
      ],
      started: [],
      audits: [],
    });
  });

  it("starts triage-experiment of acme/app as acme-app-triage-experiment, by its short name and by its floor id", async () => {
    const owners = {
      listed: ["triage-experiment"],
      otherScopes: [],
      ownVersions: [],
    };
    const FLOOR_ID = "acme-app-triage-experiment";

    const attempts = await attemptsOf([
      { deps: { lineOwners: async () => owners }, lineId: "triage-experiment" },
      { deps: { lineOwners: async () => owners }, lineId: FLOOR_ID },
    ]);

    expect({
      results: attempts.results,
      lines: attempts.started.map(([lineId]) => lineId),
      audited: attempts.audits.map(({ line }) => line),
    }).toEqual({
      results: [STARTED, STARTED],
      lines: [FLOOR_ID, FLOOR_ID],
      audited: [FLOOR_ID, FLOOR_ID],
    });
  });

  it("starts acme-intake, an organisation pack line acme/app holds its own version of, under its own id acme-intake for ghe.example.com/acme/app", async () => {
    const attempts = await attemptsOf([
      {
        deps: {
          lineOwners: async () => ({
            listed: ["acme-intake", "triage-experiment"],
            otherScopes: [],
            ownVersions: ["acme-intake"],
          }),
        },
        lineId: "acme-intake",
      },
    ]);

    expect({
      results: attempts.results,
      started: attempts.started.map(([lineId, starting]) => [
        lineId,
        starting.repo,
      ]),
    }).toEqual({
      results: [STARTED],
      started: [["acme-intake", "ghe.example.com/acme/app"]],
    });
  });

  it("refuses 403 line_not_allowed for acme-gadgets-triage-experiment, a line of acme/gadgets, starting nothing", async () => {
    const attempts = await attemptsOf([
      {
        deps: {
          lineOwners: async () => ({
            listed: ["triage-experiment"],
            otherScopes: ["acme-gadgets"],
            ownVersions: [],
          }),
        },
        lineId: "acme-gadgets-triage-experiment",
      },
    ]);

    expect(attempts).toEqual({
      results: [
        refused(
          403,
          "line_not_allowed",
          "The line belongs to another repository, which alone may start it.",
        ),
      ],
      started: [],
      audits: [],
    });
  });

  it("leaves a line no repository lists to the floor, as before", async () => {
    const attempts = await attemptsOf([
      {
        deps: {
          lineOwners: async () => ({
            listed: ["triage-experiment"],
            otherScopes: ["acme-gadgets"],
            ownVersions: [],
          }),
        },
        lineId: "00-request-intake",
      },
    ]);

    expect(attempts.started.map(([lineId]) => lineId)).toEqual([
      "00-request-intake",
    ]);
  });

  it("matches the list of repositories without regard to the case of its entries", async () => {
    const attempts = await attemptsOf([{ deps: { repos: ["ACME/App"] } }]);

    expect({ results: attempts.results, audits: attempts.audits }).toEqual({
      results: [STARTED],
      audits: [AUDITED],
    });
  });

  it("answers 503 no_floor when no floor is configured", async () => {
    expect(await attemptsOf([{ deps: { floorConfigured: false } }])).toEqual({
      results: [
        refused(
          503,
          "no_floor",
          "No floor is configured to start the line on.",
        ),
      ],
      started: [],
      audits: [],
    });
  });
});
