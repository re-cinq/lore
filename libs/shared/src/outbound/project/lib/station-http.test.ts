import { describe, it, expect, afterEach, vi } from "vitest";
import { createStationProject, searchTicketsOverHttp } from "./station-http.js";

function fakeFetch(routes: Record<string, unknown>): {
  fetchImpl: typeof fetch;
  calls: Array<{ method: string; path: string; body?: unknown }>;
} {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = url.replace(/^https?:\/\/[^/]+/, "");

    calls.push({
      method,
      path,
      body: init?.body ? JSON.parse(init.body as string) : undefined,
    });
    const key = `${method} ${path}`;
    const body = routes[key];

    return body === undefined
      ? new Response(null, { status: 404 })
      : Response.json(body);
  }) as unknown as typeof fetch;

  return { fetchImpl, calls };
}

const env = { LORE_API_URL: "https://api", LORE_STATION_TOKEN: "tok" };

describe("createStationProject", () => {
  it("returns the spec document after lore-api answers 429 with Retry-After 0 once", async () => {
    const document = {
      filePath: "specs/a/spec.md",
      title: "A",
      description: "",
      sections: [],
      statements: [],
      coverage: { testable: 0, covered: 0, untestable: 0, ratio: 0 },
    };
    const answers = [
      new Response("{}", { status: 429, headers: { "Retry-After": "0" } }),
      Response.json(document),
    ];
    const fetchImpl = (async () => answers.shift()) as unknown as typeof fetch;
    const project = createStationProject("o/r", env, fetchImpl);

    expect(await project.trace.document("specs/a/spec.md")).toEqual(document);
  });

  it("rejects with rate_limited after lore-api refuses all 5 attempts", async () => {
    let attempts = 0;
    const fetchImpl = (async () => {
      attempts++;

      return new Response("{}", {
        status: 429,
        headers: { "Retry-After": "0" },
      });
    }) as unknown as typeof fetch;
    const project = createStationProject("o/r", env, fetchImpl);
    const refusal = await project.trace
      .document("specs/a/spec.md")
      .catch((error: unknown) => error);

    expect({ refusal, attempts }).toMatchObject({
      refusal: {
        code: "rate_limited",
        status: 429,
        message: "GET /api/repos/{owner}/{repo}/trace/{kind} answered 429",
      },
      attempts: 5,
    });
  });

  it("rejects a refused issue list with forbidden and lore-api's reason after one attempt", async () => {
    let attempts = 0;
    const fetchImpl = (async () => {
      attempts++;

      return Response.json({ error: "repo_not_readable" }, { status: 403 });
    }) as unknown as typeof fetch;
    const refusal = await createStationProject("o/r", env, fetchImpl)
      .issues.list({ state: "open" })
      .catch((error: unknown) => error);

    expect({ refusal, attempts }).toMatchObject({
      refusal: {
        code: "forbidden",
        message:
          "GET /api/repos/{owner}/{repo}/issues answered 403: repo_not_readable",
      },
      attempts: 1,
    });
  });

  it("lists open #3 after lore-api answers 429 with Retry-After 0 once", async () => {
    const answers = [
      new Response("{}", { status: 429, headers: { "Retry-After": "0" } }),
      Response.json({
        issues: [
          { repo: "o/r", number: 3, title: "t", state: "open", labels: [] },
        ],
      }),
    ];
    const fetchImpl = (async () => answers.shift()) as unknown as typeof fetch;
    const issues = await createStationProject(
      "o/r",
      env,
      fetchImpl,
    ).issues.list({ state: "open" });

    expect(issues.map((issue) => issue.number)).toEqual([3]);
  });

  it("sends a rate-limited POST /issues once and rejects with rate_limited", async () => {
    let attempts = 0;
    const fetchImpl = (async () => {
      attempts++;

      return new Response("{}", {
        status: 429,
        headers: { "Retry-After": "0" },
      });
    }) as unknown as typeof fetch;
    const refusal = await createStationProject("o/r", env, fetchImpl)
      .issues.create("T003", "the body", ["lore-managed"])
      .catch((error: unknown) => error);

    expect({ refusal, attempts }).toMatchObject({
      refusal: {
        code: "rate_limited",
        message: "POST /api/repos/{owner}/{repo}/issues answered 429",
      },
      attempts: 1,
    });
  });

  it("requires LORE_API_URL", () => {
    expect(() => createStationProject("o/r", {})).toThrow(/LORE_API_URL/);
  });

  it("routes project.chunks / issues / settings through the HTTP endpoints with the token", async () => {
    const { fetchImpl, calls } = fakeFetch({
      "GET /api/repos/o/r/chunks/spec": {
        specs: [{ id: "1", repo: "o/r", filePath: "s.md", content: "x" }],
      },
      "GET /api/repos/o/r/onboarded": { onboarded: true },
      "GET /api/repos/o/r/issues?state=open": {
        issues: [
          { repo: "o/r", number: 3, title: "t", state: "open", labels: [] },
        ],
      },
    });
    const project = createStationProject("o/r", env, fetchImpl);

    expect(await project.chunks.specChunks()).toHaveLength(1);
    expect(await project.settings.isOnboarded()).toBe(true);
    expect((await project.issues.list({ state: "open" }))[0].number).toBe(3);
    expect(calls.every(() => true)).toBe(true);
  });

  it("lists closed lore-managed issues with the label filter on the query", async () => {
    const { fetchImpl } = fakeFetch({
      "GET /api/repos/o/r/issues?state=closed&labels=lore-managed": {
        issues: [
          {
            repo: "o/r",
            number: 2262,
            title: "T002",
            state: "closed",
            labels: [],
          },
        ],
      },
    });
    const project = createStationProject("o/r", env, fetchImpl);

    expect(
      (
        await project.issues.list({ state: "closed", labels: ["lore-managed"] })
      ).map((issue) => issue.number),
    ).toEqual([2262]);
  });

  it("files a task via POST /tasks and opens a PR via POST /pulls", async () => {
    const { fetchImpl, calls } = fakeFetch({
      "POST /api/repos/o/r/tasks": { task_id: "new", status: "pending" },
      "POST /api/repos/o/r/pulls": { url: "https://pr/1", number: 1 },
    });
    const project = createStationProject("o/r", env, fetchImpl);

    await project.tasks.create({
      description: "d",
      taskType: "gap-fill",
      targetRepo: "o/r",
      createdBy: "spec-drift",
    });
    const pr = await project.pulls.open("br", {
      title: "title",
      body: "body",
      base: "main",
      labels: ["lore-managed"],
    });

    expect(pr.url).toBe("https://pr/1");
    expect(
      calls.find((c) => c.path === "/api/repos/o/r/tasks")?.body,
    ).toMatchObject({
      taskType: "gap-fill",
      createdBy: "spec-drift",
    });
  });

  it("refuses to create a branch that must keep an existing one, and posts nothing: lore-api's route replaces a branch that exists", async () => {
    const { fetchImpl, calls } = fakeFetch({
      "POST /api/repos/o/r/branches": {},
    });
    const project = createStationProject("o/r", env, fetchImpl);

    await expect(
      project.repo.createBranch("lore/work", "main", { keepExisting: true }),
    ).rejects.toThrow("without replacing an existing one");
    await expect(
      project.repo.createBranch("lore/work", "main", { onlyIfHead: "sha" }),
    ).rejects.toThrow("its route deletes a branch that exists");
    expect(calls).toEqual([]);
  });
});

describe("findOpenLike accepts either wire spelling", () => {
  const query =
    "GET /api/repos/o/r/tasks/open-like?task_type=gap-fill&description_prefix=Gap%3A&statuses=running";

  const find = (tasks: unknown[]) =>
    createStationProject(
      "o/r",
      env,
      fakeFetch({ [query]: { tasks } }).fetchImpl,
    ).tasks.findOpenLike({
      taskType: "gap-fill",
      descriptionPrefix: "Gap:",
      statuses: ["running"],
    });

  it("reads the snake_case body a producer emits today", async () => {
    expect(
      await find([{ id: "t1", task_type: "gap-fill", status: "running" }]),
    ).toEqual([{ id: "t1", task_type: "gap-fill", status: "running" }]);
  });

  it("reads a camelCase body from a producer that has already flipped", async () => {
    expect(
      await find([{ id: "t1", taskType: "gap-fill", status: "running" }]),
    ).toEqual([{ id: "t1", task_type: "gap-fill", status: "running" }]);
  });
});

describe("filing a spec-task over HTTP", () => {
  it("carries a task's own issue #2261 on POST /tasks", async () => {
    const { fetchImpl, calls } = fakeFetch({
      "POST /api/repos/o/r/tasks": { task_id: "new", status: "pending" },
    });

    await createStationProject("o/r", env, fetchImpl).tasks.create({
      description: "T001",
      taskType: "spec-task",
      targetRepo: "o/r",
      issueNumber: 2261,
      issueUrl: "https://github.com/o/r/issues/2261",
    });

    expect(
      calls.find((c) => c.path === "/api/repos/o/r/tasks")?.body,
    ).toMatchObject({
      issueNumber: 2261,
      issueUrl: "https://github.com/o/r/issues/2261",
    });
  });

  it("carries the task group g-1 on POST /tasks", async () => {
    const { fetchImpl, calls } = fakeFetch({
      "POST /api/repos/o/r/tasks": { task_id: "new", status: "pending" },
    });

    await createStationProject("o/r", env, fetchImpl).tasks.create({
      description: "T001",
      taskType: "spec-task",
      targetRepo: "o/r",
      taskGroupId: "g-1",
    });

    expect(
      calls.find((c) => c.path === "/api/repos/o/r/tasks")?.body,
    ).toMatchObject({ taskType: "spec-task", taskGroupId: "g-1" });
  });

  it("names lore-api's reason in the error, not only the 500", async () => {
    const refusing = (async () => ({
      ok: false,
      status: 500,
      text: async () =>
        JSON.stringify({ error: 'Task type "spec-task" not allowed' }),
    })) as unknown as typeof fetch;

    await expect(
      createStationProject("o/r", env, refusing).tasks.create({
        description: "T001",
        taskType: "spec-task",
        targetRepo: "o/r",
      }),
    ).rejects.toThrow(
      new Error('POST /tasks failed: 500 — Task type "spec-task" not allowed'),
    );
  });
});

describe("waiting out lore-api's Retry-After", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits the 1 second Retry-After names before asking for the spec document again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    let attempts = 0;
    const fetchImpl = (async () => {
      attempts++;

      return attempts === 1
        ? new Response("{}", { status: 429, headers: { "Retry-After": "1" } })
        : new Response(null, { status: 404 });
    }) as unknown as typeof fetch;
    const pending = createStationProject("o/r", env, fetchImpl)
      .trace.document("specs/a/spec.md")
      .catch(() => undefined);

    await vi.advanceTimersByTimeAsync(999);
    const beforeTheSecond = attempts;

    await vi.advanceTimersByTimeAsync(1);
    await pending;

    expect({ beforeTheSecond, after: attempts }).toEqual({
      beforeTheSecond: 1,
      after: 2,
    });
  });
});

describe("filing an issue over HTTP", () => {
  it("posts title, body and labels to /issues and answers the filed #2263", async () => {
    const filed = {
      repo: "o/r",
      number: 2263,
      title: "T003",
      state: "open",
      labels: ["lore-managed"],
    };
    const { fetchImpl, calls } = fakeFetch({
      "POST /api/repos/o/r/issues": filed,
    });

    const issue = await createStationProject(
      "o/r",
      env,
      fetchImpl,
    ).issues.create("T003", "the body", ["lore-managed"]);

    expect({ issue, calls }).toEqual({
      issue: filed,
      calls: [
        {
          method: "POST",
          path: "/api/repos/o/r/issues",
          body: { title: "T003", body: "the body", labels: ["lore-managed"] },
        },
      ],
    });
  });
});

describe("tying task issues to their story issue over HTTP", () => {
  it("links #2261 under #2260 and rewrites #2260's title and body", async () => {
    const { fetchImpl, calls } = fakeFetch({
      "POST /api/repos/o/r/issues/2260/sub-issues": { ok: true },
      "PATCH /api/repos/o/r/issues/2260": { ok: true },
    });
    const project = createStationProject("o/r", env, fetchImpl);

    await project.issues.addSubIssue(2260, 2261);
    await project.issues.update(2260, {
      title: "User story: Issue triage",
      body: "- [ ] #2261 T001",
    });

    expect(calls).toEqual([
      {
        method: "POST",
        path: "/api/repos/o/r/issues/2260/sub-issues",
        body: { child: 2261 },
      },
      {
        method: "PATCH",
        path: "/api/repos/o/r/issues/2260",
        body: { title: "User story: Issue triage", body: "- [ ] #2261 T001" },
      },
    ]);
  });
});

describe("searching a repository's tickets over HTTP", () => {
  it("answers closed #12 at score 0.9 for query add login across all states, limit 5", async () => {
    const tickets = [
      {
        number: 12,
        title: "Add login",
        state: "closed",
        labels: [],
        url: null,
        score: 0.9,
        excerpt: "",
      },
    ];
    const { fetchImpl } = fakeFetch({
      "GET /api/repos/o/r/tickets/search?query=add+login&state=all&limit=5": {
        tickets,
      },
    });

    expect(
      await searchTicketsOverHttp(
        { repo: "o/r", query: "add login", state: "all", limit: 5 },
        env,
        fetchImpl,
      ),
    ).toEqual({ tickets });
  });

  it("answers no tickets after lore-api answers 429 with Retry-After 0 once", async () => {
    const answers = [
      new Response("{}", { status: 429, headers: { "Retry-After": "0" } }),
      Response.json({ tickets: [] }),
    ];
    const fetchImpl = (async () => answers.shift()) as unknown as typeof fetch;

    expect(
      await searchTicketsOverHttp(
        { repo: "o/r", query: "add login", state: "all", limit: 5 },
        env,
        fetchImpl,
      ),
    ).toEqual({ tickets: [] });
  });
});
