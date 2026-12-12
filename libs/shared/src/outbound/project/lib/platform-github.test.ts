import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { PlatformGitHub } from "./platform-github.js";

interface FakeFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
  previous_filename?: string;
}

const state: {
  files: FakeFile[];
  checkRuns: Array<{
    id?: number;
    app?: { slug: string } | null;
    name: string;
    status: string;
    conclusion: string | null;
    output: { title: string | null; summary: string | null };
  }>;
  statuses?: Array<{
    context: string;
    state: string;
    description?: string | null;
    target_url?: string | null;
  }>;
  statusesForbidden?: boolean;
  token: string;
  expiresAt?: string;
  labelError?: { status?: number };
  reviewCall?: Record<string, unknown>;
  prData?: Record<string, unknown>;
  treeData?: Record<string, unknown>;
  refCall?: Record<string, unknown>;
  issuesData?: Array<Record<string, unknown>>;
  issuesListCall?: Record<string, unknown>;
  releasesData?: Array<Record<string, unknown>>;
  tagsData?: Array<Record<string, unknown>>;
  pullsPages?: Array<Array<Record<string, unknown>>>;
  commitFiles?: Record<string, string[]>;
  commitInfos?: Record<string, Record<string, unknown>>;
  commitFileStatuses?: Record<
    string,
    Array<{ filename: string; status: string }>
  >;
  repoData?: Record<string, unknown>;
  comparison?: Record<string, unknown>;
  compareCall?: Record<string, unknown>;
  pullsListCall?: Record<string, unknown>;
  pullsListRows?: Array<Record<string, unknown>>;
  pagesServed: number;
  issueData?: Record<string, unknown>;
  blockersData?: Array<{ number: number; state: string }>;
  blockersCall?: Record<string, unknown>;
  requestCalls?: Array<{ route: string; params: Record<string, unknown> }>;
  requestAnswers?: Record<string, unknown>;
  issueUpdateCall?: Record<string, unknown>;
  issueComments?: Array<Record<string, unknown>>;
  createdComment?: Record<string, unknown>;
  updateCommentCall?: Record<string, unknown>;
  reviewThreadPages?: Array<Record<string, unknown>>;
  graphqlCalls: Array<{ query: string; vars: Record<string, unknown> }>;
  authCalls: Array<Record<string, unknown>>;
  createCall?: Record<string, unknown>;
  updateCall?: Record<string, unknown>;
  prNode?: { id: string; isDraft: boolean };
  job?: { steps: Array<{ name: string; conclusion: string | null }> };
  jobLog?: string;
  jobError?: { status: number };
  branchCommits?: Array<{
    sha: string;
    commit: {
      message: string;
      committer: { date: string } | null;
      author?: { email: string } | null;
    };
  }>;
  annotations?: Array<{
    path: string;
    start_line: number;
    annotation_level: string;
    message: string;
  }>;
} = {
  files: [],
  checkRuns: [],
  token: "",
  graphqlCalls: [],
  authCalls: [],
  pagesServed: 0,
};

function commentPage(params: Record<string, unknown>) {
  const perPage = Number(params.per_page ?? 30);
  const page = Number(params.page ?? 1);

  return (state.issueComments ?? []).slice(
    (page - 1) * perPage,
    page * perPage,
  );
}

function filesOfCommit(ref: string) {
  return (
    state.commitFileStatuses?.[ref] ??
    (state.commitFiles?.[ref] ?? []).map((filename) => ({ filename }))
  );
}

vi.mock("octokit", () => ({
  Octokit: class {
    hook = { before: () => {} };
    auth = async (options: Record<string, unknown> = {}) => {
      state.authCalls.push(options);

      return { token: state.token, expiresAt: state.expiresAt };
    };
    request = async (route: string, params: Record<string, unknown>) => {
      (state.requestCalls ??= []).push({ route, params });

      if (route.endsWith("/issues/{issue_number}/comments")) {
        return { data: commentPage(params) };
      }
      const answer = state.requestAnswers?.[route];

      if (answer instanceof Error) {
        throw answer;
      }

      return { data: answer ?? {} };
    };
    graphql = async (query: string, vars: Record<string, unknown>) => {
      state.graphqlCalls.push({ query, vars });

      if (query.trimStart().startsWith("mutation")) {
        return { resolveReviewThread: { thread: { id: vars.threadId } } };
      }

      if (query.includes("isDraft")) {
        return { repository: { pullRequest: state.prNode ?? null } };
      }
      const page = (state.reviewThreadPages ?? []).shift() ?? {
        nodes: [],
        pageInfo: { hasNextPage: false, endCursor: null },
      };

      return { repository: { pullRequest: { reviewThreads: page } } };
    };
    paginate = Object.assign(
      async (fn: (p: unknown) => Promise<unknown[]>, params: unknown) =>
        fn(params),
      {
        iterator: async function* (
          fn: (p: unknown) => Promise<unknown>,
          params: unknown,
        ) {
          await fn(params);

          for (const page of state.pullsPages ?? []) {
            state.pagesServed += 1;
            yield { data: page };
          }
        },
      },
    );
    rest = {
      pulls: {
        list: async (params: Record<string, unknown>) => {
          state.pullsListCall = params;

          return state.pullsListRows ?? [];
        },
        listFiles: async () => state.files,
        get: async () => ({ data: state.prData }),
        createReview: async (params: Record<string, unknown>) => {
          state.reviewCall = params;
        },
        create: async (params: Record<string, unknown>) => {
          state.createCall = params;

          return {
            data: {
              number: 7,
              title: "T",
              head: { ref: "topic" },
              state: "open",
              html_url: "https://gh/pr/7",
              draft: params.draft === true,
            },
          };
        },
        update: async (params: Record<string, unknown>) => {
          state.updateCall = params;

          return {
            data: {
              number: 7,
              title: "t",
              head: { ref: "b" },
              state: "open",
              html_url: "https://gh/pr/7",
            },
          };
        },
      },
      checks: {
        listForRef: async () => state.checkRuns,
        listAnnotations: async () => state.annotations ?? [],
      },
      actions: {
        getJobForWorkflowRun: async () => {
          if (state.jobError) {
            throw state.jobError;
          }

          return { data: state.job };
        },
        downloadJobLogsForWorkflowRun: async () => {
          if (state.jobError) {
            throw state.jobError;
          }

          return { data: state.jobLog };
        },
      },
      git: {
        getTree: async () => ({ data: state.treeData }),
        getRef: async (params: Record<string, unknown>) => {
          state.refCall = params;

          return { data: { object: { sha: "abc123" } } };
        },
      },
      repos: {
        getCombinedStatusForRef: async () => {
          if (state.statusesForbidden) {
            throw Object.assign(new Error("Resource not accessible"), {
              status: 403,
            });
          }

          return { data: { statuses: state.statuses ?? [] } };
        },
        listCommits: async () => ({ data: state.branchCommits ?? [] }),
        getCommit: async ({ ref }: { ref: string }) => ({
          data: state.commitInfos?.[ref] ?? { files: filesOfCommit(ref) },
        }),
        get: async () => ({ data: state.repoData }),
        compareCommitsWithBasehead: async (params: Record<string, unknown>) => {
          state.compareCall = params;

          return { data: state.comparison };
        },
        listReleases: async () => state.releasesData ?? [],
        listTags: async () => state.tagsData ?? [],
      },
      issues: {
        addLabels: async () => ({}),
        listForRepo: async (params: Record<string, unknown>) => {
          state.issuesListCall = params;

          return state.issuesData ?? [];
        },
        get: async () => ({ data: state.issueData }),
        update: async (params: Record<string, unknown>) => {
          state.issueUpdateCall = params;

          return { data: {} };
        },
        updateComment: async (params: Record<string, unknown>) => {
          state.updateCommentCall = params;
        },
        createComment: async (params: Record<string, unknown>) => {
          state.createdComment = params;

          return {
            data: {
              id: 777,
              html_url: "https://gh/re-cinq/lore/issues/9#c777",
            },
          };
        },
        listComments: async (params: Record<string, unknown>) => ({
          data: commentPage(params),
        }),
        listDependenciesBlockedBy: async (params: Record<string, unknown>) => {
          state.blockersCall = params;

          return state.blockersData ?? [];
        },
        createLabel: async () => {
          if (state.labelError) {
            throw state.labelError;
          }
        },
      },
    };
  },
}));

describe("PlatformGitHub auth", () => {
  it("throws a clear config error when neither App creds nor a token are set", async () => {
    const gh = new PlatformGitHub({});

    await expect(gh.listIssues("re-cinq/lore")).rejects.toThrow(
      "GitHub not configured. Set GITHUB_APP_ID/PRIVATE_KEY/INSTALLATION_ID or GITHUB_TOKEN",
    );
  });

  it("exposes the github port name", () => {
    expect(new PlatformGitHub({}).name).toBe("github");
  });
});

describe("PlatformGitHub paginated reads + helpers", () => {
  const gh = () => new PlatformGitHub({ GITHUB_TOKEN: "gh-token" });

  beforeEach(() => {
    state.files = [];
    state.checkRuns = [];
    state.statuses = undefined;
    state.token = "";
    state.labelError = undefined;
    state.reviewCall = undefined;
    state.prData = undefined;
    state.treeData = undefined;
    state.issuesData = undefined;
    state.pullsPages = undefined;
    state.pullsListRows = undefined;
    state.pagesServed = 0;
  });
  afterEach(() => vi.clearAllMocks());

  const closedPull = (
    number: number,
    updatedAt: string,
    mergedAt: string | null,
  ) => ({
    number,
    title: `PR ${number}`,
    head: { ref: `b${number}`, repo: { full_name: "someone/lore" } },
    state: "closed",
    html_url: `https://gh/pr/${number}`,
    updated_at: updatedAt,
    merged_at: mergedAt,
    created_at: "2026-09-20T07:00:00Z",
    body: `Closes #${number}`,
    user: { login: "alice" },
  });

  it("listMergedSince keeps only pulls merged at or after the cutoff, newest first", async () => {
    state.pullsPages = [
      [
        closedPull(3, "2026-09-25T09:00:00Z", "2026-09-25T08:00:00Z"),
        closedPull(2, "2026-09-25T07:00:00Z", null),
        closedPull(1, "2026-09-23T07:00:00Z", "2026-09-23T07:00:00Z"),
      ],
    ];
    const merged = await gh().listMergedSince(
      "re-cinq/lore",
      "2026-09-24T07:00:00Z",
    );

    expect(merged).toEqual([
      expect.objectContaining({
        number: 3,
        state: "merged",
        mergedAt: "2026-09-25T08:00:00Z",
        createdAt: "2026-09-20T07:00:00Z",
        headRepo: "someone/lore",
        body: "Closes #3",
        author: "alice",
      }),
    ]);
    expect(state.pullsListCall).toMatchObject({
      state: "closed",
      sort: "updated",
      direction: "desc",
    });
  });

  it("listByHead asks for every state of the head re-cinq:sync/public-main newest first and maps a merged pull", async () => {
    state.pullsListRows = [
      closedPull(8, "2026-09-25T09:00:00Z", "2026-09-25T08:00:00Z"),
    ];
    const pulls = await gh().listByHead("re-cinq/lore", "sync/public-main");

    expect({ pulls, call: state.pullsListCall }).toMatchObject({
      pulls: [{ number: 8, state: "merged", branch: "b8" }],
      call: {
        owner: "re-cinq",
        repo: "lore",
        head: "re-cinq:sync/public-main",
        state: "all",
        sort: "created",
        direction: "desc",
      },
    });
  });

  it("listMergedSince stops paging once a closed pull is older than the cutoff", async () => {
    state.pullsPages = [
      [
        closedPull(3, "2026-09-25T09:00:00Z", "2026-09-25T08:00:00Z"),
        closedPull(1, "2026-09-23T07:00:00Z", "2026-09-23T07:00:00Z"),
      ],
      [closedPull(0, "2026-09-01T07:00:00Z", "2026-09-01T07:00:00Z")],
    ];
    await gh().listMergedSince("re-cinq/lore", "2026-09-24T07:00:00Z");

    expect(state.pagesServed).toBe(1);
  });

  it("listMergedSince keeps paging while every pull is inside the window", async () => {
    state.pullsPages = [
      [closedPull(3, "2026-09-25T09:00:00Z", "2026-09-25T08:00:00Z")],
      [closedPull(2, "2026-09-25T08:00:00Z", "2026-09-25T07:30:00Z")],
    ];
    const merged = await gh().listMergedSince(
      "re-cinq/lore",
      "2026-09-24T07:00:00Z",
    );

    expect(merged.map((pr) => pr.number)).toEqual([3, 2]);
  });

  it("listIssues maps assignee logins onto assignees and close time onto closedAt", async () => {
    state.issuesData = [
      {
        number: 21,
        title: "Owned",
        state: "closed",
        labels: [],
        html_url: "https://gh/i/21",
        created_at: "2026-09-01T09:00:00Z",
        closed_at: "2026-09-25T06:00:00Z",
        assignees: [{ login: "alice" }, { login: "bob" }],
      },
    ];
    const [issue] = await gh().listIssues("re-cinq/lore", { state: "closed" });

    expect(issue).toMatchObject({
      number: 21,
      assignees: ["alice", "bob"],
      closedAt: "2026-09-25T06:00:00Z",
    });
  });

  it("listIssues keeps only issues closed at or after since when listing closed ones", async () => {
    const closed = (number: number, closedAt: string) => ({
      number,
      title: `Issue ${number}`,
      state: "closed",
      labels: [],
      html_url: `https://gh/i/${number}`,
      created_at: "2026-09-01T09:00:00Z",
      closed_at: closedAt,
    });

    state.issuesData = [
      closed(30, "2026-09-25T06:00:00Z"),
      closed(31, "2026-09-20T06:00:00Z"),
    ];
    const issues = await gh().listIssues("re-cinq/lore", {
      state: "closed",
      since: "2026-09-24T07:00:00Z",
    });

    expect(issues.map((i) => i.number)).toEqual([30]);
  });

  it("listIssues maps created_at to createdAt and drops pull requests", async () => {
    state.issuesData = [
      {
        number: 12,
        title: "Slow queries",
        state: "open",
        labels: [{ name: "priority:high" }, "bug"],
        html_url: "https://gh/i/12",
        created_at: "2026-08-02T09:00:00Z",
      },
      {
        number: 13,
        title: "A PR, not an issue",
        state: "open",
        labels: [],
        created_at: "2026-08-03T09:00:00Z",
        pull_request: {},
      },
    ];
    const issues = await gh().listIssues("re-cinq/lore");

    expect(issues).toEqual([
      {
        repo: "re-cinq/lore",
        number: 12,
        title: "Slow queries",
        state: "open",
        labels: ["priority:high", "bug"],
        url: "https://gh/i/12",
        createdAt: "2026-08-02T09:00:00Z",
      },
    ]);
  });

  it("listIssues carries the issue body and omits a null one", async () => {
    state.issuesData = [
      {
        number: 14,
        title: "Broken links",
        state: "open",
        labels: [],
        html_url: "https://gh/i/14",
        created_at: "2026-08-02T09:00:00Z",
        body: "248 links across 23 specs don't resolve.",
      },
      {
        number: 15,
        title: "Bodyless",
        state: "open",
        labels: [],
        html_url: "https://gh/i/15",
        created_at: "2026-08-02T09:00:00Z",
        body: null,
      },
    ];
    const issues = await gh().listIssues("re-cinq/lore");

    expect(issues[0]).toMatchObject({
      number: 14,
      body: "248 links across 23 specs don't resolve.",
    });
    expect(issues[1]).not.toHaveProperty("body");
  });

  it("listIssues carries a blocked-by link count of 3 and omits a count of 0", async () => {
    const dependent = (number: number, totalBlockedBy: number) => ({
      number,
      title: `Ticket ${number}`,
      state: "open",
      labels: [],
      html_url: `https://gh/i/${number}`,
      created_at: "2026-08-02T09:00:00Z",
      issue_dependencies_summary: {
        blocked_by: totalBlockedBy,
        total_blocked_by: totalBlockedBy,
      },
    });

    state.issuesData = [dependent(16, 3), dependent(17, 0)];
    const issues = await gh().listIssues("re-cinq/lore");

    expect(issues[0]).toMatchObject({ number: 16, blockedByCount: 3 });
    expect(issues[1]).not.toHaveProperty("blockedByCount");
  });

  it("listOpenBlockers asks for #16's blockers and returns only the open #39 and #155", async () => {
    state.blockersData = [
      { number: 39, state: "open" },
      { number: 23, state: "closed" },
      { number: 155, state: "open" },
    ];

    await expect(gh().listOpenBlockers("re-cinq/lore", 16)).resolves.toEqual([
      39, 155,
    ]);
    expect(state.blockersCall).toMatchObject({
      owner: "re-cinq",
      repo: "lore",
      issue_number: 16,
    });
  });

  it("addSubIssue links #2261 under #2260 by #2261's numeric id, not its number", async () => {
    state.issueData = { id: 987654, number: 2261 };
    state.requestCalls = [];

    await gh().addSubIssue("re-cinq/lore", 2260, 2261);

    expect(state.requestCalls).toEqual([
      {
        route: "POST /repos/{owner}/{repo}/issues/{issue_number}/sub_issues",
        params: {
          owner: "re-cinq",
          repo: "lore",
          issue_number: 2260,
          sub_issue_id: 987654,
        },
      },
    ]);
  });

  it("updateIssue rewrites #2260's title and body and nothing else", async () => {
    await gh().updateIssue("re-cinq/lore", 2260, {
      title: "User story: Issue triage",
      body: "- [ ] #2261 T001",
    });

    expect(state.issueUpdateCall).toEqual({
      owner: "re-cinq",
      repo: "lore",
      issue_number: 2260,
      title: "User story: Issue triage",
      body: "- [ ] #2261 T001",
    });
  });

  it("updateIssue sends labels story and ready and state closed in the PATCH body", async () => {
    await gh().updateIssue("re-cinq/lore", 2260, {
      labels: ["story", "ready"],
      state: "closed",
    });

    expect(state.issueUpdateCall).toEqual({
      owner: "re-cinq",
      repo: "lore",
      issue_number: 2260,
      labels: ["story", "ready"],
      state: "closed",
    });
  });

  it("updateIssue sends neither labels nor state when only the title changes", async () => {
    await gh().updateIssue("re-cinq/lore", 2260, { title: "Only title" });

    expect(Object.keys(state.issueUpdateCall ?? {}).sort()).toEqual([
      "issue_number",
      "owner",
      "repo",
      "title",
    ]);
  });

  it("commentOnIssue resolves to GitHub's comment id 777 and html_url", async () => {
    await expect(
      gh().commentOnIssue("re-cinq/lore", 9, "hello"),
    ).resolves.toEqual({
      id: 777,
      url: "https://gh/re-cinq/lore/issues/9#c777",
    });
  });

  it("listEveryIssueComment reads 101 comments over two pages and keeps the bot's, oldest first", async () => {
    state.issueComments = Array.from({ length: 101 }, (_, i) => ({
      id: i + 1,
      user: {
        login: i === 100 ? "lore-agent[bot]" : "alice",
        id: i === 100 ? 9001 : 5,
      },
      body: `comment ${i + 1}`,
      created_at: `2026-12-01T00:00:${String(i % 60).padStart(2, "0")}Z`,
      updated_at: "2026-12-02T00:00:00Z",
    }));

    const comments = await gh().listEveryIssueComment("re-cinq/lore", 9);

    expect({
      count: comments.length,
      first: comments[0],
      last: comments[100],
    }).toEqual({
      count: 101,
      first: {
        id: 1,
        author: { login: "alice", id: 5 },
        body: "comment 1",
        createdAt: "2026-12-01T00:00:00Z",
        updatedAt: "2026-12-02T00:00:00Z",
      },
      last: {
        id: 101,
        author: { login: "lore-agent[bot]", id: 9001 },
        body: "comment 101",
        createdAt: "2026-12-01T00:00:40Z",
        updatedAt: "2026-12-02T00:00:00Z",
      },
    });
  });

  it("listIssues asks GitHub for state=all when the filter says all", async () => {
    state.issuesData = [];

    await gh().listIssues("re-cinq/lore", { state: "all" });

    expect(state.issuesListCall).toMatchObject({ state: "all" });
  });

  it("listIssues asks GitHub for the issues opened by login alice", async () => {
    state.issuesData = [];

    await gh().listIssues("re-cinq/lore", { creator: "alice" });

    expect(state.issuesListCall).toMatchObject({ creator: "alice" });
  });

  it("getIssue reports the author login alice and a pull request flag for a pull request", async () => {
    state.issueData = {
      number: 9,
      title: "A pull",
      state: "open",
      labels: [],
      html_url: "https://gh/re-cinq/lore/pull/9",
      user: { id: 4242, login: "alice" },
      pull_request: { url: "https://api.gh/pulls/9" },
    };

    expect(await gh().getIssue("re-cinq/lore", 9)).toMatchObject({
      author: "alice",
      pullRequest: true,
    });
  });

  it("getIssue leaves author and pullRequest out for an issue with no user", async () => {
    state.issueData = {
      number: 9,
      title: "Plain",
      state: "open",
      labels: [],
      html_url: "https://gh/re-cinq/lore/issues/9",
      user: null,
    };
    const issue = await gh().getIssue("re-cinq/lore", 9);

    expect(Object.keys(issue ?? {})).not.toEqual(
      expect.arrayContaining(["author", "pullRequest"]),
    );
  });

  it("listFiles returns every changed filename (paginated past one page)", async () => {
    state.files = Array.from({ length: 31 }, (_, i) => ({
      filename: `src/f${i}.ts`,
      status: "modified",
      additions: 1,
      deletions: 0,
    }));
    const files = await gh().listFiles("re-cinq/lore", 7);

    expect(files).toHaveLength(31);
    expect(files).toContain("src/f30.ts");
  });

  it("getIssue carries the issue body and omits a null one", async () => {
    const issue = {
      number: 9,
      title: "Render the issue",
      state: "open",
      labels: [{ name: "lore-managed" }],
      html_url: "https://gh/re-cinq/lore/issues/9",
    };

    state.issueData = { ...issue, body: "## Why\nno tab switch" };
    const withBody = await gh().getIssue("re-cinq/lore", 9);

    state.issueData = { ...issue, body: null };
    const withoutBody = await gh().getIssue("re-cinq/lore", 9);
    const ref = {
      repo: "re-cinq/lore",
      number: 9,
      title: "Render the issue",
      state: "open",
      labels: ["lore-managed"],
      url: "https://gh/re-cinq/lore/issues/9",
    };

    expect({ withBody, withoutBody }).toEqual({
      withBody: { ...ref, body: "## Why\nno tab switch" },
      withoutBody: ref,
    });
  });

  it("getIssue carries the author's id, and none when GitHub names no user", async () => {
    const issue = {
      number: 9,
      title: "Render the issue",
      state: "open",
      labels: [],
      html_url: "https://gh/re-cinq/lore/issues/9",
    };

    state.issueData = { ...issue, user: { id: 4242 } };
    const withUser = await gh().getIssue("re-cinq/lore", 9);

    state.issueData = { ...issue, user: null };
    const withoutUser = await gh().getIssue("re-cinq/lore", 9);

    expect({
      withUser: withUser?.authorId,
      noUserKey: withoutUser ? "authorId" in withoutUser : "missing",
    }).toEqual({ withUser: 4242, noUserKey: false });
  });

  it("listFileChanges returns status, additions, deletions and patch per file across pages", async () => {
    state.files = [
      ...Array.from({ length: 30 }, (_, i) => ({
        filename: `src/f${i}.ts`,
        status: "modified",
        additions: 1,
        deletions: 0,
        patch: `@@ -1 +1 @@\n-old${i}\n+new${i}`,
      })),
      {
        filename: "src/renamed.ts",
        status: "renamed",
        additions: 0,
        deletions: 0,
        previous_filename: "src/original.ts",
      },
      { filename: "logo.png", status: "added", additions: 0, deletions: 0 },
    ];
    const changes = await gh().listFileChanges("re-cinq/lore", 7);

    expect(changes).toHaveLength(32);
    expect(changes[29]).toEqual({
      filename: "src/f29.ts",
      status: "modified",
      additions: 1,
      deletions: 0,
      patch: "@@ -1 +1 @@\n-old29\n+new29",
    });
    expect(changes[30]).toEqual({
      filename: "src/renamed.ts",
      status: "renamed",
      additions: 0,
      deletions: 0,
      patch: null,
      previousFilename: "src/original.ts",
    });
    expect(changes[31]).toEqual({
      filename: "logo.png",
      status: "added",
      additions: 0,
      deletions: 0,
      patch: null,
    });
  });

  it("listChecks maps each run to name/status/conclusion", async () => {
    state.checkRuns = [
      {
        id: 501,
        name: "build",
        status: "completed",
        conclusion: "success",
        output: { title: null, summary: null },
      },
    ];
    expect(await gh().listChecks("re-cinq/lore", "abc")).toEqual([
      {
        id: 501,
        name: "build",
        status: "completed",
        conclusion: "success",
        output: { title: null, summary: null },
      },
    ]);
  });

  it("listChecks carries the output title and summary a job reported", async () => {
    state.checkRuns = [
      {
        id: 502,
        name: "lint",
        status: "completed",
        conclusion: "failure",
        output: { title: "3 problems", summary: "no-unused-vars" },
      },
    ];
    expect(await gh().listChecks("re-cinq/lore", "abc")).toEqual([
      {
        id: 502,
        name: "lint",
        status: "completed",
        conclusion: "failure",
        output: { title: "3 problems", summary: "no-unused-vars" },
      },
    ]);
  });

  it("ciConclusion reports failure when any check failed", async () => {
    state.checkRuns = [
      {
        name: "a",
        status: "completed",
        conclusion: "success",
        output: { title: null, summary: null },
      },
      {
        name: "b",
        status: "completed",
        conclusion: "failure",
        output: { title: null, summary: null },
      },
    ];
    expect(await gh().ciConclusion("re-cinq/lore", "abc")).toBe("failure");
  });

  it("ciConclusion reports pending while a check is not completed", async () => {
    state.checkRuns = [
      {
        name: "a",
        status: "in_progress",
        conclusion: null,
        output: { title: null, summary: null },
      },
    ];
    expect(await gh().ciConclusion("re-cinq/lore", "abc")).toBe("pending");
  });

  it("getInstallationToken returns the auth token", async () => {
    state.token = "ghs_installtoken";
    expect(await gh().getInstallationToken()).toBe("ghs_installtoken");
  });

  it("getInstallationTokenWithExpiry returns the token with GitHub's expiry as a date", async () => {
    state.token = "ghs_installtoken";
    state.expiresAt = "2026-11-26T11:00:00Z";

    expect(await gh().getInstallationTokenWithExpiry("re-cinq/lore")).toEqual({
      token: "ghs_installtoken",
      expiresAt: new Date("2026-11-26T11:00:00Z"),
    });
  });

  it("getInstallationToken refuses an empty minted token, naming the repo and the App variables", async () => {
    state.token = "";

    await expect(gh().getInstallationToken("re-cinq/lore")).rejects.toThrow(
      /re-cinq\/lore.*GITHUB_APP_ID.*GITHUB_APP_PRIVATE_KEY.*GITHUB_APP_INSTALLATION_ID/s,
    );
  });

  it("getInstallationToken for re-cinq/lore asks for a fresh token scoped to lore, never octokit's cached one", async () => {
    state.token = "ghs_installtoken";
    await gh().getInstallationToken("re-cinq/lore");

    expect(state.authCalls.at(-1)).toEqual({
      type: "installation",
      refresh: true,
      repositoryNames: ["lore"],
    });
  });

  it("getInstallationToken for re-cinq/lore with contents:read asks GitHub for a token narrowed to contents:read", async () => {
    state.token = "ghs_installtoken";
    await gh().getInstallationToken("re-cinq/lore", { contents: "read" });

    expect(state.authCalls.at(-1)).toEqual({
      type: "installation",
      refresh: true,
      repositoryNames: ["lore"],
      permissions: { contents: "read" },
    });
  });

  it("getInstallationToken for re-cinq/lore given the repository's numeric id scopes the token by that id and sends no repository name", async () => {
    state.token = "ghs_installtoken";
    await gh().getInstallationToken("re-cinq/lore", { contents: "read" }, 2002);

    expect(state.authCalls.at(-1)).toEqual({
      type: "installation",
      refresh: true,
      repositoryIds: [2002],
      permissions: { contents: "read" },
    });
  });

  it("createLabels swallows a 422 (already exists) and continues", async () => {
    state.labelError = { status: 422 };
    await expect(
      gh().createLabels("re-cinq/lore", [{ name: "x", color: "fff" }]),
    ).resolves.toBeUndefined();
  });

  it("createLabels rethrows a non-422 error", async () => {
    state.labelError = { status: 500 };
    await expect(
      gh().createLabels("re-cinq/lore", [{ name: "x", color: "fff" }]),
    ).rejects.toMatchObject({ status: 500 });
  });

  it("createReview posts one review with the mapped comments array", async () => {
    await gh().createReview("re-cinq/lore", 7, {
      event: "COMMENT",
      body: "### Lore review",
      comments: [
        { path: "a.ts", line: 12, body: "**nit:** rename" },
        { path: "b.ts", line: 3, side: "LEFT", body: "**issue:** null" },
      ],
    });

    expect(state.reviewCall).toMatchObject({
      owner: "re-cinq",
      repo: "lore",
      pull_number: 7,
      body: "### Lore review",
      event: "COMMENT",
      comments: [
        { path: "a.ts", line: 12, body: "**nit:** rename" },
        { path: "b.ts", line: 3, side: "LEFT", body: "**issue:** null" },
      ],
    });
  });

  it("get exposes the PR head sha as headSha", async () => {
    state.prData = {
      number: 7,
      title: "t",
      head: { ref: "feat/x", sha: "deadbeef" },
      state: "open",
      html_url: "https://gh/pr/7",
      user: { login: "bob" },
    };

    expect(await gh().get("re-cinq/lore", 7)).toMatchObject({
      headSha: "deadbeef",
      branch: "feat/x",
    });
  });

  it("get exposes the author's numeric id 583231 as authorId, and no authorId for a pull request with no user", async () => {
    const pull = {
      number: 7,
      title: "t",
      head: { ref: "feat/x", sha: "deadbeef" },
      state: "open",
      html_url: "https://gh/pr/7",
    };

    state.prData = { ...pull, user: { login: "bob", id: 583231 } };
    const authored = await gh().get("re-cinq/lore", 7);

    state.prData = { ...pull, user: null };
    const ghost = await gh().get("re-cinq/lore", 7);

    expect([authored?.authorId, ghost && "authorId" in ghost]).toEqual([
      583231,
      false,
    ]);
  });

  it("get exposes node id PR_kw_7 and base branch main", async () => {
    state.prData = {
      number: 7,
      title: "t",
      head: { ref: "feat/x", sha: "deadbeef" },
      base: { ref: "main" },
      node_id: "PR_kw_7",
      state: "open",
      html_url: "https://gh/pr/7",
      user: { login: "bob" },
    };

    expect(await gh().get("re-cinq/lore", 7)).toMatchObject({
      nodeId: "PR_kw_7",
      baseBranch: "main",
    });
  });

  it("get reads an armed auto-merge as autoMerge true", async () => {
    state.prData = {
      number: 7,
      title: "t",
      head: { ref: "feat/x", sha: "deadbeef" },
      state: "open",
      html_url: "https://gh/pr/7",
      user: { login: "bob" },
      auto_merge: { merge_method: "squash" },
    };

    expect(await gh().get("re-cinq/lore", 7)).toMatchObject({
      autoMerge: true,
    });
  });

  it("listTree throws instead of returning a truncated tree", async () => {
    state.treeData = {
      truncated: true,
      tree: [{ type: "blob", path: "specs/a.md" }],
    };

    await expect(gh().listTree("re-cinq/lore", "main")).rejects.toThrow(
      new Error(
        "Recursive tree fetch for re-cinq/lore was truncated by GitHub — refusing to return a partial file list",
      ),
    );
  });

  it("listTree returns blob paths from a complete tree", async () => {
    state.treeData = {
      truncated: false,
      tree: [
        { type: "blob", path: "specs/a.md" },
        { type: "tree", path: "specs" },
      ],
    };

    expect(await gh().listTree("re-cinq/lore", "main")).toEqual(["specs/a.md"]);
  });

  it("reads heads/main of re-cinq/lore and answers its head sha abc123", async () => {
    const sha = await gh().branchHeadSha("re-cinq/lore", "main");

    expect({ sha, call: state.refCall }).toEqual({
      sha: "abc123",
      call: { owner: "re-cinq", repo: "lore", ref: "heads/main" },
    });
  });
});

describe("PlatformGitHub review threads (GraphQL)", () => {
  const gh = () => new PlatformGitHub({ GITHUB_TOKEN: "gh-token" });

  beforeEach(() => {
    state.reviewThreadPages = [];
    state.graphqlCalls = [];
  });
  afterEach(() => vi.clearAllMocks());

  it("listReviewThreads maps nodes and stitches pages past the first cursor", async () => {
    state.reviewThreadPages = [
      {
        nodes: [
          {
            id: "PRRT_1",
            isResolved: false,
            isOutdated: false,
            path: "src/a.ts",
            comments: {
              nodes: [
                {
                  databaseId: 101,
                  author: { login: "lore-reviewer" },
                  originalCommit: { oid: "c0ffee" },
                },
                { databaseId: 102, author: null, originalCommit: null },
              ],
            },
          },
        ],
        pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
      },
      {
        nodes: [
          {
            id: "PRRT_2",
            isResolved: true,
            isOutdated: true,
            path: null,
            comments: {
              nodes: [{ databaseId: null, author: null, originalCommit: null }],
            },
          },
        ],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    ];

    const threads = await gh().listReviewThreads("re-cinq/lore", 7);

    expect(threads).toEqual([
      {
        id: "PRRT_1",
        isResolved: false,
        isOutdated: false,
        path: "src/a.ts",
        comments: [
          { databaseId: 101, author: "lore-reviewer", commitSha: "c0ffee" },
          { databaseId: 102, author: null, commitSha: null },
        ],
      },
      {
        id: "PRRT_2",
        isResolved: true,
        isOutdated: true,
        path: null,
        comments: [{ databaseId: null, author: null, commitSha: null }],
      },
    ]);
    expect(state.graphqlCalls[1]?.vars).toMatchObject({
      owner: "re-cinq",
      name: "lore",
      number: 7,
      cursor: "cursor-1",
    });
  });

  it("resolveReviewThread sends the mutation carrying the thread node id", async () => {
    await gh().resolveReviewThread("PRRT_42");

    expect(state.graphqlCalls).toHaveLength(1);
    expect(state.graphqlCalls[0]?.query).toContain("resolveReviewThread");
    expect(state.graphqlCalls[0]?.vars).toEqual({ threadId: "PRRT_42" });
  });

  it("open creates a draft pull request when asked for one", async () => {
    await gh().open("re-cinq/lore", "topic", {
      title: "T",
      body: "B",
      base: "main",
      labels: [],
      draft: true,
    });

    expect(state.createCall).toMatchObject({ draft: true });
  });

  it("open creates a ready pull request by default", async () => {
    await gh().open("re-cinq/lore", "topic", {
      title: "T",
      body: "B",
      base: "main",
    });

    expect(state.createCall?.draft).toBeFalsy();
  });

  it("update rewrites the body of an existing pull request", async () => {
    await gh().update("re-cinq/lore", 7, { body: "rewritten" });

    expect(state.updateCall).toMatchObject({
      owner: "re-cinq",
      repo: "lore",
      pull_number: 7,
      body: "rewritten",
    });
  });

  it("close sets the pull request's state to closed", async () => {
    await gh().close("re-cinq/lore", 7);

    expect(state.updateCall).toEqual({
      owner: "re-cinq",
      repo: "lore",
      pull_number: 7,
      state: "closed",
    });
  });

  it("markReady sends the mutation carrying the pull request node id", async () => {
    state.prNode = { id: "PR_42", isDraft: true };

    await gh().markReady("re-cinq/lore", 7);

    expect(state.graphqlCalls).toHaveLength(2);
    expect(state.graphqlCalls[1]?.query).toContain(
      "markPullRequestReadyForReview",
    );
    expect(state.graphqlCalls[1]?.vars).toEqual({ pullRequestId: "PR_42" });
  });

  it("markReady sends no mutation for a pull request already out of draft", async () => {
    state.prNode = { id: "PR_42", isDraft: false };

    await gh().markReady("re-cinq/lore", 7);

    expect(state.graphqlCalls).toHaveLength(1);
  });

  it("markReady sends no mutation when the pull request cannot be read", async () => {
    state.prNode = undefined;

    await gh().markReady("re-cinq/lore", 7);

    expect(state.graphqlCalls).toHaveLength(1);
  });
});

describe("PlatformGitHub Actions job reads", () => {
  const gh = () => new PlatformGitHub({ GITHUB_TOKEN: "gh-token" });

  beforeEach(() => {
    state.checkRuns = [];
  });

  it("listChecks keeps each run's id and the app that published it, since an Actions run's id is its job id", async () => {
    state.checkRuns = [
      {
        id: 102930584180,
        app: { slug: "github-actions" },
        name: "build-test",
        status: "completed",
        conclusion: "failure",
        output: { title: null, summary: null },
      },
    ];
    expect(await gh().listChecks("re-cinq/bowman-ui", "f58642f4")).toEqual([
      {
        id: 102930584180,
        app: "github-actions",
        name: "build-test",
        status: "completed",
        conclusion: "failure",
        output: { title: null, summary: null },
      },
    ]);
  });
});

describe("PlatformGitHub failedJob", () => {
  const gh = () => new PlatformGitHub({ GITHUB_TOKEN: "gh-token" });

  beforeEach(() => {
    state.job = undefined;
    state.jobLog = undefined;
    state.jobError = undefined;
    state.annotations = undefined;
  });

  it("failedJob returns the failed step names and what the failing step printed", async () => {
    state.job = {
      steps: [
        { name: "Set up job", conclusion: "success" },
        { name: "Lint (--max-warnings 0)", conclusion: "failure" },
        { name: "Typecheck", conclusion: "skipped" },
      ],
    };
    state.jobLog = [
      "2026-09-10T15:19:24.9890197Z ##[endgroup]",
      "2026-09-10T15:19:33.0741174Z /home/runner/work/bowman-ui/bowman-ui/specs/bowman-ui-theming-tokens/spec.md",
      '2026-09-10T15:19:33.0771169Z ##[error]  6:1  error  Status "shipped" does not match',
      "2026-09-10T15:19:33.3498151Z ##[error]Process completed with exit code 1.",
    ].join("\n");
    expect(await gh().failedJob("re-cinq/bowman-ui", 102930584180)).toEqual({
      annotations: [],
      steps: ["Lint (--max-warnings 0)"],
      tail: [
        "/home/runner/work/bowman-ui/bowman-ui/specs/bowman-ui-theming-tokens/spec.md",
        '6:1  error  Status "shipped" does not match',
      ],
      unreadable: [],
    });
  });

  it("failedJob renders the check run's failure-level annotations as path:line message, dropping warnings", async () => {
    state.job = { steps: [{ name: "Lint", conclusion: "failure" }] };
    state.jobLog = "";
    state.annotations = [
      {
        path: "specs/web-ui-theming/spec.md",
        start_line: 60,
        annotation_level: "warning",
        message: "Testable statement has no test link",
      },
      {
        path: "specs/testing-standards/spec.md",
        start_line: 7,
        annotation_level: "failure",
        message:
          'Status "draft" does not match this spec\'s test-link coverage',
      },
    ];
    expect(await gh().failedJob("re-cinq/bowman-ui", 102930584180)).toEqual({
      annotations: [
        'specs/testing-standards/spec.md:7 Status "draft" does not match this spec\'s test-link coverage',
      ],
      steps: ["Lint"],
      tail: [],
      unreadable: [],
    });
  });
});

describe("PlatformGitHub failedJob when GitHub refuses", () => {
  const gh = () => new PlatformGitHub({ GITHUB_TOKEN: "gh-token" });

  beforeEach(() => {
    state.job = undefined;
    state.jobLog = undefined;
    state.jobError = undefined;
    state.annotations = undefined;
  });

  it("failedJob keeps the annotations and names the job and log reads GitHub refused with 403", async () => {
    state.jobError = { status: 403 };
    state.annotations = [
      {
        path: "apps/api/src/configuration/config.ts",
        start_line: 23,
        annotation_level: "failure",
        message: "Function 'getConfig' has too many lines (33)",
      },
    ];

    expect(await gh().failedJob("acme/widgets", 102930584180)).toEqual({
      annotations: [
        "apps/api/src/configuration/config.ts:23 Function 'getConfig' has too many lines (33)",
      ],
      steps: [],
      tail: [],
      unreadable: ["job (403)", "log (403)"],
    });
  });
});

describe("PlatformGitHub branch reads for the CI tools", () => {
  const gh = () => new PlatformGitHub({ GITHUB_TOKEN: "gh-token" });

  it("commitEmailOf returns the author email of the login's newest commit", async () => {
    state.branchCommits = [
      {
        sha: "a1",
        commit: {
          message: "feat",
          committer: null,
          author: { email: "bogdan@re-cinq.com" },
        },
      },
    ];

    expect(await gh().commitEmailOf("re-cinq/lore", "gedaiu")).toBe(
      "bogdan@re-cinq.com",
    );
  });

  it("commitEmailOf returns null for a login with no commits in the repo", async () => {
    state.branchCommits = [];

    expect(await gh().commitEmailOf("re-cinq/lore", "vvondruska")).toBe(null);
  });

  it("commitEmailOf returns null for a GitHub noreply address", async () => {
    state.branchCommits = [
      {
        sha: "a1",
        commit: {
          message: "feat",
          committer: null,
          author: { email: "123+gedaiu@users.noreply.github.com" },
        },
      },
    ];

    expect(await gh().commitEmailOf("re-cinq/lore", "gedaiu")).toBe(null);
  });

  it("listBranchCommits returns the branch's commits oldest-first, the order listCommits uses, so ciJudgedSha reads both alike", async () => {
    state.branchCommits = [
      {
        sha: "newest",
        commit: {
          message: "style: prettier [skip ci]",
          committer: { date: "2026-09-09T13:00:00Z" },
        },
      },
      {
        sha: "older",
        commit: { message: "feat: round 4", committer: null },
      },
    ];
    expect(await gh().listBranchCommits("re-cinq/lore", "topic", 30)).toEqual([
      { sha: "older", message: "feat: round 4", date: "" },
      {
        sha: "newest",
        message: "style: prettier [skip ci]",
        date: "2026-09-09T13:00:00Z",
      },
    ]);
  });

  it("listBranchHistory reads main newest-first from the commit listing, stops at the cursor, keeps the newest two of the three commits above it, and answers them oldest-first with the files each changed", async () => {
    const listed = (sha: string, message: string) => ({
      sha,
      parents: [{ sha: `${sha}-parent` }],
      commit: { message, author: { name: "Szabo Bogdan", date: `${sha}-at` } },
    });

    state.pullsPages = [
      [listed("c3", "Three (#3)\n\nCloses #9\n"), listed("c2", "Two")],
      [listed("c1", "One"), listed("cursor", "Old"), listed("c0", "Older")],
    ];
    state.commitFiles = { c3: ["apps/a.ts", "libs/b.ts"] };
    const history = await gh().listBranchHistory("re-cinq/lore", "main", {
      until: "cursor",
      limit: 2,
    });

    expect(history).toEqual([
      {
        sha: "c2",
        parents: ["c2-parent"],
        subject: "Two",
        body: "",
        author: "Szabo Bogdan",
        authoredAt: "c2-at",
        files: [],
      },
      {
        sha: "c3",
        parents: ["c3-parent"],
        subject: "Three (#3)",
        body: "Closes #9",
        author: "Szabo Bogdan",
        authoredAt: "c3-at",
        files: ["apps/a.ts", "libs/b.ts"],
      },
    ]);
  });

  it("listTrackerActivity asks for every issue and pull request updated since the cursor, oldest first, and answers the first two of three as tracked entries, stopping before the next page", async () => {
    const row = (number: number, extra: Record<string, unknown> = {}) => ({
      number,
      title: `Title ${number}`,
      body: null,
      user: { login: "gedaiu" },
      labels: ["utopia", { name: "lore" }],
      created_at: `${number}-opened`,
      closed_at: null,
      updated_at: `${number}-updated`,
      ...extra,
    });

    state.pullsPages = [
      [
        row(5),
        row(6, {
          body: "Closes #5",
          closed_at: "6-closed",
          pull_request: { merged_at: "6-merged" },
        }),
      ],
      [row(7)],
    ];
    state.pagesServed = 0;
    const activity = await gh().listTrackerActivity("re-cinq/lore", {
      since: "2026-10-16T00:00:00Z",
      limit: 2,
    });

    expect({
      activity,
      call: state.issuesListCall,
      pages: state.pagesServed,
    }).toEqual({
      activity: [
        {
          kind: "issue",
          number: 5,
          title: "Title 5",
          body: "",
          author: "gedaiu",
          labels: ["utopia", "lore"],
          openedAt: "5-opened",
          closedAt: null,
          mergedAt: null,
          updatedAt: "5-updated",
        },
        {
          kind: "pull",
          number: 6,
          title: "Title 6",
          body: "Closes #5",
          author: "gedaiu",
          labels: ["utopia", "lore"],
          openedAt: "6-opened",
          closedAt: "6-closed",
          mergedAt: "6-merged",
          updatedAt: "6-updated",
        },
      ],
      call: {
        owner: "re-cinq",
        repo: "lore",
        state: "all",
        sort: "updated",
        direction: "asc",
        since: "2026-10-16T00:00:00Z",
        per_page: 100,
      },
      pages: 1,
    });
  });

  it("listReleases answers the published releases with their tag, name, notes, author and publish time, leaving out a draft", async () => {
    state.releasesData = [
      {
        tag_name: "v1.2.0",
        name: "Lore 1.2",
        body: "Notes",
        draft: false,
        author: { login: "gedaiu" },
        published_at: "2026-10-17T09:00:00Z",
      },
      {
        tag_name: "v1.3.0",
        name: null,
        body: null,
        draft: true,
        author: { login: "gedaiu" },
        published_at: null,
      },
    ];

    expect(await gh().listReleases("re-cinq/lore")).toEqual([
      {
        tag: "v1.2.0",
        name: "Lore 1.2",
        body: "Notes",
        author: "gedaiu",
        publishedAt: "2026-10-17T09:00:00Z",
      },
    ]);
  });

  it("listTags answers each tag's name and the commit it points to", async () => {
    state.tagsData = [{ name: "v1.2.0", commit: { sha: "abc123" } }];

    expect(await gh().listTags("re-cinq/lore")).toEqual([
      { name: "v1.2.0", sha: "abc123" },
    ]);
  });

  it("jobLog returns the job's raw log", async () => {
    state.jobLog =
      "2026-09-09T13:06:58.1703793Z ##[error]    7:1  error  Status";
    state.jobError = undefined;
    expect(await gh().jobLog("re-cinq/lore", 102476456760)).toBe(
      "2026-09-09T13:06:58.1703793Z ##[error]    7:1  error  Status",
    );
  });

  it("jobLog returns null when GitHub has no such job (404)", async () => {
    state.jobError = { status: 404 };
    expect(await gh().jobLog("re-cinq/lore", 102476456760)).toBe(null);
  });

  it("jobLog rejects with GitHub's 403 when the log read is refused", async () => {
    state.jobError = { status: 403 };
    await expect(
      gh().jobLog("re-cinq/lore", 102476456760),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe("PlatformGitHub auto-merge", () => {
  const gh = () => new PlatformGitHub({ GITHUB_TOKEN: "gh-token" });

  beforeEach(() => {
    state.graphqlCalls = [];
  });

  it("enablePullRequestAutoMerge sends PR_123 with merge method SQUASH when no method is given", async () => {
    await gh().enablePullRequestAutoMerge("PR_123");

    expect(state.graphqlCalls).toMatchObject([
      {
        query: expect.stringContaining("enablePullRequestAutoMerge"),
        vars: { pullRequestId: "PR_123", mergeMethod: "SQUASH" },
      },
    ]);
  });

  it("enablePullRequestAutoMerge sends merge method REBASE for rebase", async () => {
    await gh().enablePullRequestAutoMerge("PR_123", "rebase");

    expect(state.graphqlCalls[0]?.vars).toEqual({
      pullRequestId: "PR_123",
      mergeMethod: "REBASE",
    });
  });

  it("disablePullRequestAutoMerge sends PR_456 to the disable mutation", async () => {
    await gh().disablePullRequestAutoMerge("PR_456");

    expect(state.graphqlCalls).toMatchObject([
      {
        query: expect.stringContaining("disablePullRequestAutoMerge"),
        vars: { pullRequestId: "PR_456" },
      },
    ]);
  });
});

describe("PlatformGitHub branch rule and mergeability reads", () => {
  const gh = () => new PlatformGitHub({ GITHUB_TOKEN: "gh-token" });
  const RULES = "GET /repos/{owner}/{repo}/rules/branches/{branch}";
  const CLASSIC = "GET /repos/{owner}/{repo}/branches/{branch}/protection";
  const missing = () => Object.assign(new Error("Not Found"), { status: 404 });

  beforeEach(() => {
    state.requestAnswers = undefined;
    state.prData = undefined;
  });

  it("getBranchRule reads 1 approval, Code Owners review and checks build and lint from a ruleset", async () => {
    state.requestAnswers = {
      [RULES]: [
        {
          type: "pull_request",
          parameters: {
            required_approving_review_count: 1,
            require_code_owner_review: true,
          },
        },
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: [{ context: "build" }, { context: "lint" }],
          },
        },
      ],
      [CLASSIC]: missing(),
    };

    expect(await gh().getBranchRule("re-cinq/lore", "main")).toEqual({
      requiredApprovals: 1,
      codeOwnersReview: true,
      requiredChecks: ["build", "lint"],
      classicProtectionReadable: true,
    });
  });

  it("getBranchRule merges classic protection's 2 approvals and test check with a ruleset's build check", async () => {
    state.requestAnswers = {
      [RULES]: [
        {
          type: "required_status_checks",
          parameters: { required_status_checks: [{ context: "build" }] },
        },
      ],
      [CLASSIC]: {
        required_pull_request_reviews: {
          required_approving_review_count: 2,
          require_code_owner_reviews: false,
        },
        required_status_checks: {
          contexts: ["test"],
          checks: [{ context: "test" }, { context: "build" }],
        },
      },
    };

    expect(await gh().getBranchRule("re-cinq/lore", "main")).toEqual({
      requiredApprovals: 2,
      codeOwnersReview: false,
      requiredChecks: ["build", "test"],
      classicProtectionReadable: true,
    });
  });

  it("getBranchRule answers 0 approvals and no checks for an unprotected branch", async () => {
    state.requestAnswers = { [RULES]: [], [CLASSIC]: missing() };

    expect(await gh().getBranchRule("re-cinq/lore", "main")).toEqual({
      requiredApprovals: 0,
      codeOwnersReview: false,
      requiredChecks: [],
      classicProtectionReadable: true,
    });
  });

  it("getBranchRule reads 1 approval from the ruleset and marks classicProtectionReadable false when classic protection answers 403", async () => {
    state.requestAnswers = {
      [RULES]: [
        {
          type: "pull_request",
          parameters: { required_approving_review_count: 1 },
        },
      ],
      [CLASSIC]: Object.assign(
        new Error("Resource not accessible by integration"),
        { status: 403 },
      ),
    };

    expect(await gh().getBranchRule("re-cinq/lore", "main")).toEqual({
      requiredApprovals: 1,
      codeOwnersReview: false,
      requiredChecks: [],
      classicProtectionReadable: false,
    });
  });

  it("getMergeability reads mergeable true with state blocked", async () => {
    state.prData = { mergeable: true, mergeable_state: "blocked" };

    expect(await gh().getMergeability("re-cinq/lore", 42)).toEqual({
      mergeable: true,
      state: "blocked",
    });
  });

  it("getMergeability reads mergeable null with state unknown while GitHub computes it", async () => {
    state.prData = { mergeable: null, mergeable_state: "unknown" };

    expect(await gh().getMergeability("re-cinq/lore", 42)).toEqual({
      mergeable: null,
      state: "unknown",
    });
  });
});

describe("PlatformGitHub commit statuses", () => {
  const gh = () => new PlatformGitHub({ GITHUB_TOKEN: "gh-token" });

  beforeEach(() => {
    state.checkRuns = [];
    state.statuses = undefined;
    state.statusesForbidden = false;
  });

  it("ciConclusion reads a ref that reports only commit statuses, all success, as success", async () => {
    state.statuses = [{ context: "ci/azure", state: "success" }];
    expect(await gh().ciConclusion("re-cinq/lore", "abc")).toBe("success");
  });

  it("ciConclusion reports failure for a failing or erroring commit status", async () => {
    state.statuses = [
      { context: "ci/a", state: "success" },
      { context: "ci/b", state: "error" },
    ];
    expect(await gh().ciConclusion("re-cinq/lore", "abc")).toBe("failure");
  });

  it("ciConclusion reports pending for a pending commit status", async () => {
    state.statuses = [{ context: "ci/azure", state: "pending" }];
    expect(await gh().ciConclusion("re-cinq/lore", "abc")).toBe("pending");
  });

  it("ciConclusion reports none for a ref with neither check runs nor statuses", async () => {
    expect(await gh().ciConclusion("re-cinq/lore", "abc")).toBe("none");
  });

  it("listChecks reports a pending commit status as in progress with no conclusion", async () => {
    state.statuses = [{ context: "ci/azure", state: "pending" }];
    expect(await gh().listChecks("re-cinq/lore", "abc")).toContainEqual(
      expect.objectContaining({
        name: "ci/azure",
        status: "in_progress",
        conclusion: null,
      }),
    );
  });

  it("ciConclusion reads check runs alone when the installation may not read commit statuses (403)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    state.statusesForbidden = true;
    state.checkRuns = [
      {
        name: "build",
        status: "completed",
        conclusion: "success",
        output: { title: null, summary: null },
      },
    ];
    expect(await gh().ciConclusion("re-cinq/lore", "abc")).toBe("success");
    warn.mockRestore();
  });
});

describe("PlatformGitHub updateIssueComment", () => {
  const gh = () => new PlatformGitHub({ GITHUB_TOKEN: "gh-token" });

  beforeEach(() => {
    state.updateCommentCall = undefined;
  });

  it("updateIssueComment sends owner, repo, comment_id and body to the REST PATCH adapter", async () => {
    await gh().updateIssueComment("re-cinq/lore", 42, "new body");

    expect(state.updateCommentCall).toEqual({
      owner: "re-cinq",
      repo: "lore",
      comment_id: 42,
      body: "new body",
    });
  });
});

describe("PlatformGitHub userIdOfLogin", () => {
  beforeEach(() => {
    state.requestCalls = [];
    state.requestAnswers = {};
  });

  it("userIdOfLogin asks GitHub for the user behind a bot login and answers its numeric id 9001", async () => {
    state.requestAnswers = { "GET /users/{username}": { id: 9001 } };

    const id = await new PlatformGitHub({
      GITHUB_TOKEN: "gh-token",
    }).userIdOfLogin("re-cinq/lore", "lore-agent[bot]");

    expect({ id, calls: state.requestCalls }).toEqual({
      id: 9001,
      calls: [
        {
          route: "GET /users/{username}",
          params: { username: "lore-agent[bot]" },
        },
      ],
    });
  });

  it("userIdOfLogin throws when GitHub does not answer, so no id is assumed", async () => {
    state.requestAnswers = {
      "GET /users/{username}": Object.assign(new Error("boom"), {
        status: 502,
      }),
    };

    await expect(
      new PlatformGitHub({ GITHUB_TOKEN: "gh-token" }).userIdOfLogin(
        "re-cinq/lore",
        "lore-agent[bot]",
      ),
    ).rejects.toThrow("boom");
  });
});

describe("PlatformGitHub revokeInstallationToken", () => {
  beforeEach(() => {
    state.requestCalls = [];
    state.requestAnswers = {};
  });

  it("revokeInstallationToken sends DELETE /installation/token with the token it revokes", async () => {
    const gh = new PlatformGitHub({});

    await gh.revokeInstallationToken("ghs_marked");

    expect(state.requestCalls).toEqual([
      { route: "DELETE /installation/token", params: undefined },
    ]);
  });

  it("revokeInstallationToken throws when GitHub does not confirm, so the caller retries", async () => {
    state.requestAnswers = {
      "DELETE /installation/token": Object.assign(new Error("boom"), {
        status: 502,
      }),
    };

    await expect(
      new PlatformGitHub({}).revokeInstallationToken("ghs_marked"),
    ).rejects.toThrow("boom");
  });
});

describe("PlatformGitHub git reads", () => {
  const gh = () => new PlatformGitHub({ GITHUB_TOKEN: "gh-token" });
  const pullOf = (fields: Record<string, unknown>) => ({
    number: 7,
    title: "t",
    head: { ref: "feat/x", sha: "deadbeef" },
    html_url: "https://gh/pr/7",
    user: { login: "bob" },
    ...fields,
  });

  beforeEach(() => {
    state.repoData = undefined;
    state.commitInfos = undefined;
    state.comparison = undefined;
    state.compareCall = undefined;
    state.commitFileStatuses = undefined;
    state.checkRuns = [];
    state.statuses = undefined;
    state.statusesForbidden = false;
    state.prData = undefined;
    state.pullsListRows = undefined;
  });

  it("repository answers main and internal from the default_branch and visibility GitHub sends", async () => {
    state.repoData = {
      default_branch: "main",
      visibility: "internal",
      private: true,
    };

    expect(await gh().repository("re-cinq/lore")).toEqual({
      defaultBranch: "main",
      visibility: "internal",
    });
  });

  it("repository answers private for private true and public for private false when GitHub sends no visibility", async () => {
    state.repoData = { default_branch: "main", private: true };
    const closed = await gh().repository("re-cinq/lore");

    state.repoData = { default_branch: "main", private: false };
    const open = await gh().repository("re-cinq/lore");

    expect([closed, open]).toEqual([
      { defaultBranch: "main", visibility: "private" },
      { defaultBranch: "main", visibility: "public" },
    ]);
  });

  it("compareRefs answers 2 ahead, 1 behind and the files of main...feature/x", async () => {
    state.comparison = {
      ahead_by: 2,
      behind_by: 1,
      status: "diverged",
      files: [
        { filename: "src/a.ts", status: "modified", additions: 3 },
        { filename: "b.md", status: "added", additions: 1 },
      ],
    };
    const comparison = await gh().compareRefs(
      "re-cinq/lore",
      "main",
      "feature/x",
    );

    expect({ comparison, basehead: state.compareCall?.basehead }).toEqual({
      comparison: {
        ahead: 2,
        behind: 1,
        files: [
          { filename: "src/a.ts", status: "modified" },
          { filename: "b.md", status: "added" },
        ],
      },
      basehead: "main...feature/x",
    });
  });

  it("compareRefs with commits asked answers the sha, message and author login of each commit of 100 per page, the git author name when the login is unknown", async () => {
    state.comparison = {
      ahead_by: 2,
      behind_by: 0,
      status: "ahead",
      files: [],
      commits: [
        {
          sha: "c1",
          commit: { message: "first", author: { name: "Ada L" } },
          author: { login: "ada" },
        },
        {
          sha: "c2",
          commit: { message: "second", author: { name: "Grace H" } },
          author: null,
        },
      ],
    };
    const comparison = await gh().compareRefs(
      "re-cinq/lore",
      "main",
      "feature/x",
      { commits: true },
    );

    expect({ comparison, perPage: state.compareCall?.per_page }).toEqual({
      comparison: {
        ahead: 2,
        behind: 0,
        files: [],
        commits: [
          { sha: "c1", message: "first", author: "ada" },
          { sha: "c2", message: "second", author: "Grace H" },
        ],
      },
      perPage: 100,
    });
  });

  it("compareRefs without commits asked answers no commits key", async () => {
    state.comparison = {
      ahead_by: 1,
      behind_by: 0,
      status: "ahead",
      files: [],
      commits: [{ sha: "c1", commit: { message: "first" }, author: null }],
    };

    expect(await gh().compareRefs("re-cinq/lore", "main", "feature/x")).toEqual(
      { ahead: 1, behind: 0, files: [] },
    );
  });

  it("commitInfo answers the sha, message and parent shas of the commit", async () => {
    state.commitInfos = {
      abc123: {
        sha: "abc123",
        commit: { message: "merge it" },
        parents: [{ sha: "p1" }, { sha: "p2" }],
      },
    };

    expect(await gh().commitInfo("re-cinq/lore", "abc123")).toEqual({
      sha: "abc123",
      message: "merge it",
      parents: ["p1", "p2"],
    });
  });

  it("commitFiles answers src/a.ts modified and b.md added for the commit", async () => {
    state.commitFileStatuses = {
      abc123: [
        { filename: "src/a.ts", status: "modified" },
        { filename: "b.md", status: "added" },
      ],
    };

    expect(await gh().commitFiles("re-cinq/lore", "abc123")).toEqual([
      { filename: "src/a.ts", status: "modified" },
      { filename: "b.md", status: "added" },
    ]);
  });

  it("checksOf answers the check runs and the commit statuses as two lists, a running run with null conclusion and no app as null", async () => {
    state.checkRuns = [
      {
        id: 11,
        app: { slug: "github-actions" },
        name: "build",
        status: "completed",
        conclusion: "success",
        output: { title: null, summary: null },
      },
      {
        id: 12,
        app: null,
        name: "deploy",
        status: "in_progress",
        conclusion: null,
        output: { title: null, summary: null },
      },
    ];
    state.statuses = [
      {
        context: "ci/azure",
        state: "pending",
        description: "Queued",
        target_url: "https://ci/1",
      },
    ];

    expect(await gh().checksOf("re-cinq/lore", "abc")).toEqual({
      checkRuns: [
        {
          id: 11,
          name: "build",
          status: "completed",
          conclusion: "success",
          app: "github-actions",
        },
        {
          id: 12,
          name: "deploy",
          status: "in_progress",
          conclusion: null,
          app: null,
        },
      ],
      statuses: [
        {
          context: "ci/azure",
          state: "pending",
          description: "Queued",
          targetUrl: "https://ci/1",
        },
      ],
    });
  });

  it("checksOf answers no statuses when GitHub refuses the statuses read with 403", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    state.statusesForbidden = true;
    state.checkRuns = [
      {
        id: 11,
        app: { slug: "github-actions" },
        name: "build",
        status: "completed",
        conclusion: "success",
        output: { title: null, summary: null },
      },
    ];

    expect(await gh().checksOf("re-cinq/lore", "abc")).toEqual({
      checkRuns: [
        {
          id: 11,
          name: "build",
          status: "completed",
          conclusion: "success",
          app: "github-actions",
        },
      ],
      statuses: [],
    });
    warn.mockRestore();
  });

  it("get carries closed_at as closedAt for a closed and a merged pull request and leaves it out for an open one", async () => {
    state.prData = pullOf({
      state: "closed",
      closed_at: "2026-12-01T10:00:00Z",
    });
    const closed = await gh().get("re-cinq/lore", 7);

    state.prData = pullOf({
      state: "closed",
      closed_at: "2026-12-02T10:00:00Z",
      merged_at: "2026-12-02T10:00:00Z",
    });
    const merged = await gh().get("re-cinq/lore", 7);

    state.prData = pullOf({ state: "open", closed_at: null });
    const open = await gh().get("re-cinq/lore", 7);

    expect({
      closed: closed?.closedAt,
      merged: merged?.closedAt,
      open: open && "closedAt" in open,
    }).toEqual({
      closed: "2026-12-01T10:00:00Z",
      merged: "2026-12-02T10:00:00Z",
      open: false,
    });
  });

  it("listByHead carries closed_at as closedAt for a closed and a merged pull request and leaves it out for an open one", async () => {
    state.pullsListRows = [
      pullOf({ number: 1, state: "closed", closed_at: "2026-12-01T10:00:00Z" }),
      pullOf({
        number: 2,
        state: "closed",
        closed_at: "2026-12-02T10:00:00Z",
        merged_at: "2026-12-02T10:00:00Z",
      }),
      pullOf({ number: 3, state: "open", closed_at: null }),
    ];
    const pulls = await gh().listByHead("re-cinq/lore", "feat/x");

    expect(
      pulls.map((pull) => ({
        closedAt: pull.closedAt,
        has: "closedAt" in pull,
      })),
    ).toEqual([
      { closedAt: "2026-12-01T10:00:00Z", has: true },
      { closedAt: "2026-12-02T10:00:00Z", has: true },
      { closedAt: undefined, has: false },
    ]);
  });
});
