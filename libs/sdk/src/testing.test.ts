import { describe, expect, it } from "vitest";
import {
  ACME,
  NOTES_HASH,
  NOW,
  PATCH_HASH,
  SPEC,
  TASK,
  UNREFERENCED_HASH,
} from "./fake/seed.fixtures.js";
import { createTestLore, SeedSchema, startFakeLore } from "./testing.js";
import { VIEW_CASES } from "./view-cases.fixtures.js";
import type { LoreClient, ProjectViews } from "./index.js";

type ProjectKnowledge = ProjectViews["knowledge"];

const now = () => NOW;
const admin = () => createTestLore(ACME, { scopes: ["admin"], now });
const payments = (lore = admin()) => lore.project("acme/payments");
const refusalOf = (call: Promise<unknown>) =>
  call.then(
    () => "answered",
    ({ code, status, reason }: Record<string, unknown>) => ({
      code,
      status,
      reason,
    }),
  );

const SEEDED_CASES = VIEW_CASES.filter(
  ([name]) => !name.includes("percent-encodes"),
);

describe("createTestLore", () => {
  it.each(SEEDED_CASES)(
    "answers every view call with a body its route's contract accepts: %s",
    async (_name, call) => {
      expect(await refusalOf(call(admin()))).toBe("answered");
    },
  );

  it("answers the seeded context of acme/payments from the builder", async () => {
    expect(await payments().context.build({ query: "retries?" })).toEqual({
      text: "Stripe retries a webhook for 3 days.",
      builder: "on",
    });
  });

  it("answers the first of two seeded tasks for a limit of 1", async () => {
    expect(await payments().tasks.recent(1)).toEqual({ tasks: [TASK] });
  });

  it("answers the seeded spec by its path, and its path in the list of specs", async () => {
    const trace = payments().trace;

    expect({
      document: await trace.read("document", { path: SPEC.filePath }),
      specs: await trace.read("specs"),
    }).toEqual({ document: SPEC, specs: { specs: [SPEC.filePath] } });
  });

  it("starts empty with no seed and no options: no runs", async () => {
    expect((await createTestLore().runs.list()).runs).toEqual([]);
  });

  it("answers no tasks, with no limit named, for a repository seeded with none", async () => {
    const lore = createTestLore({ repos: { "acme/empty": {} } });

    expect(await lore.project("acme/empty").tasks.recent()).toEqual({
      tasks: [],
    });
  });

  it("keeps two clients apart: an issue filed through one is not in the other", async () => {
    const first = payments();

    await first.issues.create({ title: "Only here", body: "" });

    expect(
      (await payments().issues.list()).issues.map(({ number }) => number),
    ).toEqual([412]);
  });
});

describe("the fake Lore's loops", () => {
  it("lists review on, implementation on and paused for out of model credit, merge off", async () => {
    const { loops } = await payments().loops.list();

    expect(
      loops
        .filter(({ key }) =>
          ["review", "implementation", "merge"].includes(key),
        )
        .map(({ key, enabled, paused }) => ({ key, enabled, paused })),
    ).toEqual([
      {
        key: "implementation",
        enabled: true,
        paused: {
          reason: "out of model credit",
          run_id: null,
          at: NOW,
          until: null,
        },
      },
      { key: "review", enabled: true, paused: null },
      { key: "merge", enabled: false, paused: null },
    ]);
  });

  it("switches merge on and review off, and the next list says so", async () => {
    const repo = payments();

    await repo.loops.enable("merge");
    await repo.loops.disable("review");
    const { loops } = await repo.loops.list();

    expect(
      Object.fromEntries(loops.map(({ key, enabled }) => [key, enabled])),
    ).toMatchObject({ merge: true, review: false });
  });

  it("lifts the pause of implementation when it is switched on", async () => {
    const repo = payments();

    await repo.loops.enable("implementation");
    const { loops } = await repo.loops.list();

    expect(loops.find(({ key }) => key === "implementation")).toMatchObject({
      enabled: true,
      paused: null,
    });
  });

  it("lifts the pause of implementation when it is switched off", async () => {
    const repo = payments();

    await repo.loops.disable("implementation");
    const { loops } = await repo.loops.list();

    expect(loops.find(({ key }) => key === "implementation")).toMatchObject({
      enabled: false,
      paused: null,
    });
  });

  it("resumes the paused implementation loop", async () => {
    const repo = payments();
    const resumed = await repo.loops.resume("implementation");
    const { loops } = await repo.loops.list();

    expect({
      resumed,
      paused: loops.find(({ key }) => key === "implementation")?.paused,
    }).toEqual({
      resumed: { ok: true, key: "implementation", rerun_run_id: null },
      paused: null,
    });
  });

  it("starts the loop on open #412, refuses closed #413 with issue_closed and unknown #9 with bad_request", async () => {
    const { loops } = payments();

    expect({
      open: await loops.startTicket(412),
      closed: await refusalOf(loops.startTicket(413)),
      unknown: await refusalOf(loops.startTicket(9)),
    }).toEqual({
      open: { ok: true, issue_number: 412 },
      closed: { code: "conflict", status: 409, reason: "issue_closed" },
      unknown: {
        code: "bad_request",
        status: 400,
        reason: "issue #9 not found",
      },
    });
  });
});

describe("the fake Lore's plans", () => {
  it("lists plan-1 in review and plan-2 superseded", async () => {
    expect((await payments().plans.list()).plans).toEqual([
      {
        id: "plan-1",
        title: "Webhook retries",
        type: "feature",
        status: "in-review",
        version: 1,
        createdBy: "seed",
        updatedAt: NOW,
      },
      {
        id: "plan-2",
        title: "Old plan",
        type: "feature",
        status: "superseded",
        version: 1,
        createdBy: "seed",
        updatedAt: NOW,
      },
    ]);
  });

  it("approves a plan seeded in draft", async () => {
    const lore = createTestLore({
      repos: {
        "acme/payments": {
          plans: [{ id: "plan-3", title: "Draft", status: "draft" }],
        },
      },
    });
    const approved = await lore
      .project("acme/payments")
      .plans.approve("plan-3", { approvedBy: "ana" });

    expect(approved.status).toBe("approved");
  });

  it("approves plan-1 as ana, then refuses to approve it twice, a superseded plan-2 and an unknown plan-9", async () => {
    const { plans } = payments();
    const approved = await plans.approve("plan-1", { approvedBy: "ana" });

    expect({
      approved: { status: approved.status, approval: approved.approval },
      twice: await refusalOf(plans.approve("plan-1", { approvedBy: "ana" })),
      superseded: await refusalOf(
        plans.approve("plan-2", { approvedBy: "ana" }),
      ),
      unknown: await refusalOf(plans.approve("plan-9", { approvedBy: "ana" })),
    }).toEqual({
      approved: {
        status: "approved",
        approval: {
          mode: "manual",
          approvedBy: "ana",
          approvedAt: NOW,
          version: 1,
        },
      },
      twice: {
        code: "conflict",
        status: 409,
        reason: "plan plan-1 is approved",
      },
      superseded: {
        code: "conflict",
        status: 409,
        reason: "plan plan-2 is superseded",
      },
      unknown: {
        code: "not_found",
        status: 404,
        reason: "plan plan-9 not found",
      },
    });
  });
});

describe("the testing entry", () => {
  it("exports the server the command starts and the seed's schema", async () => {
    const lore = await startFakeLore();

    await lore.close();

    expect({
      url: /^http:\/\/127\.0\.0\.1:\d+$/.test(lore.url),
      emptySeed: SeedSchema.safeParse({}).success,
      listSeed: SeedSchema.safeParse([]).success,
    }).toEqual({ url: true, emptySeed: true, listSeed: false });
  });
});

describe("the fake Lore's issues and tickets", () => {
  it("lists open #412 by default and closed #413 for both of its labels, none for a label it lacks", async () => {
    const { issues } = payments();
    const numbers = async (query?: Parameters<typeof issues.list>[0]) =>
      (await issues.list(query)).issues.map(({ number }) => number);

    expect({
      open: await numbers(),
      closed: await numbers({
        state: "closed",
        labels: "lore-managed,priority:high",
      }),
      missing: await numbers({ state: "closed", labels: "lore-managed,bug" }),
    }).toEqual({ open: [412], closed: [413], missing: [] });
  });

  it("files #414 after #413, lists it with open #412, edits its title and keeps its body", async () => {
    const { issues } = payments();
    const filed = await issues.create({
      title: "Retry webhooks",
      body: "Dedupe on event id.",
      labels: ["lore-managed"],
    });

    await issues.update(414, { title: "Retry Stripe webhooks" });
    const listed = (await issues.list()).issues.map(({ number }) => number);

    expect({ filed, listed, read: await issues.get(414) }).toEqual({
      listed: [412, 414],
      filed: {
        repo: "acme/payments",
        number: 414,
        title: "Retry webhooks",
        state: "open",
        labels: ["lore-managed"],
      },
      read: {
        number: 414,
        title: "Retry Stripe webhooks",
        state: "open",
        url: null,
        body: "Dedupe on event id.",
      },
    });
  });

  it("edits the body of #412 and keeps its title", async () => {
    const { issues } = payments();

    await issues.update(412, { body: "Dedupe on the event id." });

    expect(await issues.get(412)).toMatchObject({
      title: "Retry webhooks",
      body: "Dedupe on the event id.",
    });
  });

  it("answers five of six matching tickets when the search names no limit", async () => {
    const lore = createTestLore({
      repos: {
        "acme/payments": {
          issues: [1, 2, 3, 4, 5, 6].map((number) => ({
            number,
            title: "Retry webhooks",
          })),
        },
      },
    });
    const found = await lore
      .project("acme/payments")
      .tickets.search({ query: "webhooks" });

    expect(found.tickets.map(({ number }) => number)).toEqual([1, 2, 3, 4, 5]);
  });

  it("files #1 in a repository seeded with no issues", async () => {
    const lore = createTestLore({ repos: { "acme/empty": {} } });
    const filed = await lore
      .project("acme/empty")
      .issues.create({ title: "First", body: "" });

    expect(filed.number).toBe(1);
  });

  it("answers not_found for issue #9 on a read and on an edit", async () => {
    const { issues } = payments();
    const missing = {
      code: "not_found",
      status: 404,
      reason: "issue #9 not found",
    };

    expect({
      read: await refusalOf(issues.get(9)),
      edit: await refusalOf(issues.update(9, { body: "x" })),
    }).toEqual({ read: missing, edit: missing });
  });

  it("ranks #413 at 1 and #412 at 0.5 for dedupe webhooks, keeps only open #412 when asked, and one ticket for a limit of 1", async () => {
    const { tickets } = payments();
    const scores = async (query: Parameters<typeof tickets.search>[0]) =>
      (await tickets.search(query)).tickets.map(({ number, score }) => [
        number,
        score,
      ]);

    expect({
      all: await scores({ query: "dedupe webhooks" }),
      open: await scores({ query: "dedupe webhooks", state: "open" }),
      one: await scores({ query: "dedupe webhooks", limit: 1 }),
      none: await scores({ query: "kubernetes" }),
    }).toEqual({
      all: [
        [413, 1],
        [412, 0.5],
      ],
      open: [[412, 0.5]],
      one: [[413, 1]],
      none: [],
    });
  });
});

describe("the fake Lore's repositories", () => {
  const THREE = {
    repos: {
      "acme/payments": { team: "billing" },
      "acme/billing": {},
      "zeta/docs": {},
    },
  };
  const names = async (
    query?: Parameters<LoreClient["projects"]["list"]>[0],
  ) => {
    const { repos, ...page } = await createTestLore(THREE, {
      now,
    }).projects.list(query);

    return { ...page, names: repos.map(({ full_name }) => full_name) };
  };

  it("lists acme/payments of the team billing, onboarded when the fake started, never ingested and its onboarding merged", async () => {
    expect(await admin().projects.list()).toEqual({
      repos: [
        {
          full_name: "acme/payments",
          owner: "acme",
          name: "payments",
          team: "billing",
          onboarded_at: NOW,
          last_ingested_at: null,
          onboarding_pr_merged: true,
        },
      ],
      total: 1,
      limit: 100,
      offset: 0,
    });
  });

  it("lists three repositories in the seed's order, the second and third for limit=2&offset=1, none past the end, and 100 at most", async () => {
    expect({
      all: await names(),
      window: await names({ limit: 2, offset: 1 }),
      past: await names({ offset: 3 }),
      clamped: (await names({ limit: 500 })).limit,
    }).toEqual({
      all: {
        names: ["acme/payments", "acme/billing", "zeta/docs"],
        total: 3,
        limit: 100,
        offset: 0,
      },
      window: {
        names: ["acme/billing", "zeta/docs"],
        total: 3,
        limit: 2,
        offset: 1,
      },
      past: { names: [], total: 3, limit: 100, offset: 3 },
      clamped: 100,
    });
  });

  it("lists a repository with no team as team null, and none for an empty seed", async () => {
    expect({
      billing: (await createTestLore(THREE).projects.list()).repos[1].team,
      empty: (await createTestLore().projects.list()).repos,
    }).toEqual({ billing: null, empty: [] });
  });

  it.each([
    ["limit 0", { limit: 0 }],
    ["limit 1.5", { limit: 1.5 }],
    ["offset -1", { offset: -1 }],
    ["offset 0.5", { offset: 0.5 }],
  ])("refuses a list with %s as bad_request", async (_name, query) => {
    expect(await refusalOf(admin().projects.list(query))).toMatchObject({
      code: "bad_request",
      status: 400,
    });
  });

  it("refuses the list with insufficient_scope for a token that holds write but not read", async () => {
    const lore = createTestLore(ACME, { scopes: ["write"], now });

    expect(await refusalOf(lore.projects.list())).toMatchObject({
      code: "insufficient_scope",
      status: 403,
    });
  });
});

describe("the fake Lore's knowledge", () => {
  const found = async (search: Parameters<ProjectKnowledge["search"]>[0]) => {
    const { status, hits, has_more } =
      await payments().knowledge.search(search);

    return {
      status,
      has_more,
      hits: hits.map(({ key, score }) => [key, score]),
    };
  };

  it("ranks the issue and the commit at 1 and the spec at 0.5 for dedupe webhooks, each hit with its kind, whole content and seq 0", async () => {
    const { hits } = await payments().knowledge.search({
      query: "dedupe webhooks",
    });

    expect(hits).toEqual([
      {
        kind: "issues",
        key: "issue:413",
        text: "Dedupe webhooks on event id.",
        score: 1,
        seq: 0,
      },
      {
        kind: "history",
        key: "commit:1e7912b",
        text: "fix: dedupe webhooks before the retry",
        score: 1,
        seq: 0,
      },
      {
        kind: "docs",
        key: "doc:specs/webhooks/spec.md",
        text: "# Webhooks\n\nStripe retries a webhook for 3 days.",
        score: 0.5,
        seq: 0,
      },
    ]);
  });

  it("keeps only the commit for kind=history, the second and third hit for limit=2&offset=1, and nothing for kubernetes", async () => {
    expect({
      history: await found({ query: "dedupe webhooks", kind: "history" }),
      window: await found({ query: "dedupe webhooks", limit: 2, offset: 1 }),
      none: await found({ query: "kubernetes" }),
    }).toEqual({
      history: {
        status: "ok",
        has_more: false,
        hits: [["commit:1e7912b", 1]],
      },
      window: {
        status: "ok",
        has_more: false,
        hits: [
          ["commit:1e7912b", 1],
          ["doc:specs/webhooks/spec.md", 0.5],
        ],
      },
      none: { status: "ok", has_more: false, hits: [] },
    });
  });

  it("says has_more for the first of three hits and not for the last", async () => {
    expect({
      first: (await found({ query: "webhooks", limit: 1 })).has_more,
      last: (await found({ query: "webhooks", limit: 1, offset: 2 })).has_more,
    }).toEqual({ first: true, last: false });
  });

  it("fetches the spec's content, not_found for issue:9 and for the spec's key asked as an issue", async () => {
    const { knowledge } = payments();

    expect({
      spec: await knowledge.fetch("docs", "doc:specs/webhooks/spec.md"),
      missing: await knowledge.fetch("issues", "issue:9"),
      otherKind: await knowledge.fetch("issues", "doc:specs/webhooks/spec.md"),
    }).toEqual({
      spec: {
        status: "found",
        content: "# Webhooks\n\nStripe retries a webhook for 3 days.",
      },
      missing: { status: "not_found", content: null },
      otherKind: { status: "not_found", content: null },
    });
  });

  it("answers not_set_up to a search and a fetch for a repository seeded with no knowledge", async () => {
    const { knowledge } = createTestLore({
      repos: { "acme/billing": {} },
    }).project("acme/billing");

    expect({
      search: await knowledge.search({ query: "webhooks" }),
      fetch: await knowledge.fetch("docs", "doc:a"),
    }).toEqual({
      search: { status: "not_set_up", hits: [], has_more: false },
      fetch: { status: "not_set_up", content: null },
    });
  });

  it("answers ok and no hits for a repository seeded with an empty knowledge list", async () => {
    const { knowledge } = createTestLore({
      repos: { "acme/billing": { knowledge: [] } },
    }).project("acme/billing");

    expect(await knowledge.search({ query: "webhooks" })).toEqual({
      status: "ok",
      hits: [],
      has_more: false,
    });
  });

  it.each([
    ["no query", { query: "" }],
    ["the kind code", { query: "a", kind: "code" as never }],
    ["limit 51", { query: "a", limit: 51 }],
    ["limit 0", { query: "a", limit: 0 }],
    ["offset -1", { query: "a", offset: -1 }],
    ["offset 60 with limit 50", { query: "a", limit: 50, offset: 60 }],
    ["limit 1.5", { query: "a", limit: 1.5 }],
    ["offset 0.5", { query: "a", offset: 0.5 }],
  ])("refuses a search with %s as bad_request", async (_name, search) => {
    expect(await refusalOf(payments().knowledge.search(search))).toMatchObject({
      code: "bad_request",
      status: 400,
    });
  });

  it("refuses a fetch of the kind code and one with an empty key as bad_request", async () => {
    const { knowledge } = payments();

    expect({
      kind: await refusalOf(knowledge.fetch("code" as never, "a")),
      key: await refusalOf(knowledge.fetch("docs", "")),
    }).toMatchObject({
      kind: { code: "bad_request" },
      key: { code: "bad_request" },
    });
  });

  it("refuses a search and a fetch with insufficient_scope for a token that holds write but not read", async () => {
    const { knowledge } = payments(
      createTestLore(ACME, { scopes: ["write"], now }),
    );

    expect({
      search: await refusalOf(knowledge.search({ query: "webhooks" })),
      fetch: await refusalOf(
        knowledge.fetch("docs", "doc:specs/webhooks/spec.md"),
      ),
    }).toMatchObject({
      search: { code: "insufficient_scope", status: 403 },
      fetch: { code: "insufficient_scope", status: 403 },
    });
  });

  it("answers not_found for a repository the seed does not hold", async () => {
    expect(
      await refusalOf(
        admin().project("acme/billing").knowledge.search({ query: "a" }),
      ),
    ).toMatchObject({ code: "not_found" });
  });
});

describe("the fake Lore's memory and episodes", () => {
  it("writes version 2 of gotchas/webhooks and finds its new value first for retries", async () => {
    const lore = admin();
    const written = await lore.memory.write({
      key: "gotchas/webhooks",
      value: "Stripe retries for 3 days.",
      agent_id: "ana",
    });

    expect({
      written,
      hits: await lore.memory.search({ query: "stripe retries" }),
    }).toEqual({
      written: {
        key: "gotchas/webhooks",
        version: 2,
        agent_id: "ana",
        created_at: NOW,
      },
      hits: [
        {
          key: "gotchas/webhooks",
          value: "Stripe retries for 3 days.",
          score: 1,
          agent_id: "ana",
          source: "memory",
        },
      ],
    });
  });

  it("writes version 1 of a new key as the agent fake, and answers one hit for a limit of 1", async () => {
    const lore = admin();
    const written = await lore.memory.write({ key: "on-call", value: "Ana" });
    const hits = await lore.memory.search({ query: "a e", limit: 1 });

    expect({ written, hits: hits.length }).toEqual({
      written: {
        key: "on-call",
        version: 1,
        agent_id: "fake",
        created_at: NOW,
      },
      hits: 1,
    });
  });

  it("numbers the episodes it is given episode-1 then episode-2", async () => {
    const { episodes } = admin();

    expect([
      await episodes.write({ content: "Deploy rolled back." }),
      await episodes.write({ content: "Deploy went out." }),
    ]).toEqual([
      { status: "ok", episode_id: "episode-1" },
      { status: "ok", episode_id: "episode-2" },
    ]);
  });
});

describe("the fake Lore's runs and line starts", () => {
  it("lists run-1 for acme/payments with its two stations, and run-2 for the line code-review", async () => {
    const { runs } = admin();
    const page = await runs.list({ repo: "acme/payments" });

    expect({
      rows: page.runs.map(({ id, status, pipeline }) => ({
        id,
        status,
        pipeline,
      })),
      cursor: page.next_cursor,
      reviews: (await runs.list({ line: "code-review" })).runs.map(
        ({ id }) => id,
      ),
      finished: (await runs.list({ status: "finished", limit: 1 })).runs.map(
        ({ id }) => id,
      ),
    }).toEqual({
      rows: [
        {
          id: "run-1",
          status: "running",
          pipeline: [
            { node_id: "tdd-round", state: "success" },
            { node_id: "await-ci", state: "running" },
            { node_id: "gate", state: "running" },
          ],
        },
      ],
      cursor: null,
      reviews: ["run-2"],
      finished: ["run-2"],
    });
  });

  it("reads run-1 with its stations, the log of tdd-round, and refuses run-9 and the station deploy", async () => {
    const { runs } = admin();
    const run = await runs.get("run-1");

    expect({
      line: run.line.blueprintName,
      stations: run.nodes.map(({ station, outcome }) => [station, outcome]),
      log: await runs.nodeLogs("run-1", "tdd-round"),
      waiting: (await runs.nodeLogs("run-1", "await-ci")).phase,
      noRun: await refusalOf(runs.get("run-9")),
      noStation: await refusalOf(runs.nodeLogs("run-1", "deploy")),
    }).toEqual({
      line: "implementation-loop",
      stations: [
        ["tdd-round", "success"],
        ["await-ci", null],
        ["gate", null],
      ],
      log: {
        available: true,
        logs: "3 tests pass",
        phase: "success",
        podName: null,
        archived: false,
      },
      waiting: "running",
      noRun: { code: "not_found", status: 404, reason: "run run-9 not found" },
      noStation: {
        code: "not_found",
        status: 404,
        reason: "node deploy not found",
      },
    });
  });

  it("reads a run whose id holds a space and a slash", async () => {
    const lore = createTestLore({
      runs: [{ id: "run 1/x", line: "triage", repo: "acme/payments" }],
    });

    expect((await lore.runs.get("run 1/x")).line.id).toBe("run 1/x");
  });

  it("starts triage on github.com/acme/payments as run-3, queued in the run list with its start items", async () => {
    const lore = admin();
    const startItems = {
      issue_url: {
        kind: "value" as const,
        ref: "https://github.com/acme/payments/issues/412",
        by: "acme-bot",
      },
    };
    const started = await lore.lines.start("triage", {
      repo: "github.com/acme/payments",
      startItems,
    });

    expect({
      started,
      listed: (await lore.runs.list({ line: "triage" })).runs.map(
        ({ id, repo, status }) => ({ id, repo, status }),
      ),
      args: (await lore.runs.get("run-3")).line.args,
    }).toEqual({
      started: {
        run: {
          id: "run-3",
          lineId: "triage",
          lineHash: "fake",
          repo: "acme/payments",
          subjectKey: null,
          startItems,
          outcome: null,
          reason: null,
          createdAt: NOW,
          finishedAt: null,
        },
        joined: false,
      },
      listed: [{ id: "run-3", repo: "acme/payments", status: "queued" }],
      args: startItems,
    });
  });
});

describe("the fake Lore's floor reads", () => {
  const RUN_1_START_ITEMS = {
    issue_url: {
      kind: "value",
      ref: "https://github.com/acme/payments/issues/412",
      by: "acme-bot",
    },
    branch: { kind: "git", ref: "lore/412", by: "lore", sha: "abc123" },
  };
  const NOTES_ITEM = { kind: "file", ref: NOTES_HASH, by: "tdd-round" };
  const REJECTED_VISIT = {
    id: "visit-1",
    nodeId: "gate",
    iteration: 1,
    openedAt: NOW,
    closedAt: "2026-12-04T09:30:00.000Z",
    brief: { needs: { branch: "lore/412" } },
    report: {
      outcome: "rejected",
      produced: { head_sha: "abc123" },
      error: null,
    },
  };
  const OPEN_VISIT = {
    id: "visit-2",
    nodeId: "gate",
    iteration: 2,
    openedAt: NOW,
    closedAt: null,
    brief: { needs: { diff: PATCH_HASH } },
    report: null,
  };
  const APPROVED = {
    name: "station_run.reported",
    payload: { report: { outcome: "approved" } },
    dedupeKey: "answer-visit-2",
  };

  it("reads the bag of run-1 with its start items, and refuses the bag of run-9", async () => {
    const { runs } = admin();

    expect({
      bag: await runs.bag("run-1"),
      noRun: await refusalOf(runs.bag("run-9")),
    }).toEqual({
      bag: {
        run: {
          id: "run-1",
          repo: "acme/payments",
          lineId: "implementation-loop",
          outcome: null,
          reason: null,
        },
        bag: { ...RUN_1_START_ITEMS, review_notes: NOTES_ITEM },
      },
      noRun: { code: "not_found", status: 404, reason: "run run-9 not found" },
    });
  });

  it("reads a started line's start items as its bag and in its run list row", async () => {
    const lore = admin();
    const startItems = {
      issue_url: {
        kind: "value" as const,
        ref: "https://github.com/acme/payments/issues/413",
        by: "acme-bot",
      },
    };

    await lore.lines.start("triage", {
      repo: "github.com/acme/payments",
      startItems,
    });

    expect({
      bag: (await lore.runs.bag("run-3")).bag,
      row: (await lore.runs.list({ line: "triage" })).runs[0].startItems,
    }).toEqual({ bag: startItems, row: startItems });
  });

  it("lists only the queued and running runs for open, each with its start items", async () => {
    const lore = admin();

    await lore.lines.start("triage", {
      repo: "github.com/acme/payments",
      startItems: {},
    });
    const { runs } = await lore.runs.list({ open: true });

    expect(
      runs.map(({ id, status, startItems }) => ({ id, status, startItems })),
    ).toEqual([
      { id: "run-1", status: "running", startItems: RUN_1_START_ITEMS },
      { id: "run-3", status: "queued", startItems: {} },
    ]);
  });

  it("reads the visits of gate oldest first, only visit-2 when open, and none for a station the run lacks", async () => {
    const { runs } = admin();

    expect({
      all: await runs.visits("run-1", { node: "gate" }),
      open: await runs.visits("run-1", { node: "gate", open: true }),
      none: await runs.visits("run-1", { node: "deploy" }),
      noRun: await refusalOf(runs.visits("run-9", { node: "gate" })),
    }).toEqual({
      all: { visits: [REJECTED_VISIT, OPEN_VISIT] },
      open: { visits: [OPEN_VISIT] },
      none: { visits: [] },
      noRun: { code: "not_found", status: 404, reason: "run run-9 not found" },
    });
  });

  it("closes visit-2 with its report when answered, and a later visits read shows it", async () => {
    const { runs } = admin();
    const answered = await runs.answerVisit("run-1", "visit-2", {
      ...APPROVED,
      payload: {
        report: { outcome: "approved", produced: { head_sha: "def456" } },
      },
    });

    expect({
      answered,
      visits: await runs.visits("run-1", { node: "gate" }),
    }).toEqual({
      answered: { deadAt: null, droppedAt: null, lastError: null },
      visits: {
        visits: [
          REJECTED_VISIT,
          {
            ...OPEN_VISIT,
            closedAt: NOW,
            report: {
              outcome: "approved",
              produced: { head_sha: "def456" },
              error: null,
            },
          },
        ],
      },
    });
  });

  it("answers the same dedupeKey twice with the same 200 and the visit as the first answer left it", async () => {
    const { runs } = admin();
    const first = await runs.answerVisit("run-1", "visit-2", APPROVED);
    const visitsAfterFirst = await runs.visits("run-1", { node: "gate" });
    const second = await runs.answerVisit("run-1", "visit-2", {
      ...APPROVED,
      payload: { report: { outcome: "rejected" } },
    });

    expect({
      second,
      visits: await runs.visits("run-1", { node: "gate" }),
    }).toEqual({ second: first, visits: visitsAfterFirst });
  });

  it("refuses an answer to the closed visit-1 as conflict, to visit-2 of run-2 as not_found, and an event other than station_run.reported as forbidden", async () => {
    const { runs } = admin();

    expect({
      closed: await refusalOf(runs.answerVisit("run-1", "visit-1", APPROVED)),
      otherRun: await refusalOf(runs.answerVisit("run-2", "visit-2", APPROVED)),
      noRun: await refusalOf(runs.answerVisit("run-9", "visit-2", APPROVED)),
      otherEvent: await refusalOf(
        runs.answerVisit("run-1", "visit-2", {
          ...APPROVED,
          name: "run.cancelled",
        }),
      ),
    }).toMatchObject({
      closed: { code: "conflict", status: 409 },
      otherRun: { code: "not_found", status: 404 },
      noRun: { code: "not_found", status: 404 },
      otherEvent: { code: "forbidden", status: 403 },
    });
  });

  it("refuses answerVisit to a read token as insufficient_scope while it still reads the bag, the visits and a blob", async () => {
    const lore = createTestLore(ACME, { scopes: ["read"], now });

    expect({
      answer: await refusalOf(
        lore.runs.answerVisit("run-1", "visit-2", APPROVED),
      ),
      bag: (await lore.runs.bag("run-1")).run.id,
      visits: (await lore.runs.visits("run-1", { node: "gate" })).visits.length,
      blob: (await lore.blobs.get(NOTES_HASH, { run: "run-1" })).mime,
    }).toMatchObject({
      answer: { code: "insufficient_scope", status: 403 },
      bag: "run-1",
      visits: 2,
      blob: "text/plain",
    });
  });

  it("reads the bytes of a text blob from a bag item and of a base64 blob from a visit's needs", async () => {
    const { blobs } = admin();

    expect({
      text: await blobs.get(NOTES_HASH, { run: "run-1" }),
      binary: await blobs.get(PATCH_HASH, { run: "run-1" }),
    }).toEqual({
      text: {
        bytes: new TextEncoder().encode("Retry on 5xx only."),
        mime: "text/plain",
      },
      binary: {
        bytes: new Uint8Array([0, 1, 255]),
        mime: "application/octet-stream",
      },
    });
  });

  it("refuses a blob the run does not refer to, and a blob of run-9, as not_found", async () => {
    const { blobs } = admin();

    expect({
      unreferenced: await refusalOf(
        blobs.get(UNREFERENCED_HASH, { run: "run-1" }),
      ),
      noRun: await refusalOf(blobs.get(NOTES_HASH, { run: "run-9" })),
    }).toMatchObject({
      unreferenced: { code: "not_found", status: 404 },
      noRun: { code: "not_found", status: 404 },
    });
  });
});

describe("the fake Lore's story issues", () => {
  const ANA = { login: "ana", id: 7 };
  const BOT = { login: "dependabot[bot]", id: 49699333 };
  const LORE_APP = { login: "lore[bot]", id: 0 };
  const FIRST_COMMENT = {
    id: 1,
    author: ANA,
    body: "Looks right",
    createdAt: "2026-12-04T09:00:00.000Z",
    updatedAt: "2026-12-04T09:00:00.000Z",
  };
  const BOT_COMMENT = {
    id: 2,
    author: BOT,
    body: "Bumped stripe",
    createdAt: "2026-12-04T09:30:00.000Z",
    updatedAt: "2026-12-04T09:30:00.000Z",
  };
  const storySeed = () => ({
    repos: {
      "acme/payments": {
        issues: [
          {
            number: 412,
            title: "Retry webhooks",
            body: "Stripe retries for 3 days.",
            labels: ["lore-managed"],
            comments: [BOT_COMMENT, FIRST_COMMENT],
          },
          { number: 413, title: "Dedupe webhooks", state: "closed" as const },
        ],
        collaborators: {
          octocat: "write" as const,
          root: "admin" as const,
          ana: "read" as const,
          ghost: "none" as const,
        },
      },
    },
  });
  const story = (scopes: ("read" | "write" | "admin")[] = ["admin"]) =>
    createTestLore(storySeed(), { scopes, now }).project("acme/payments")
      .issues;
  const labelsOf = async (issues: ReturnType<typeof story>, number = 412) =>
    (await issues.list({ state: "all" })).issues.find(
      (row) => row.number === number,
    )?.labels;

  it("answers the comments of #412 oldest first, the bot's included", async () => {
    expect(await story().comments(412)).toEqual({
      comments: [FIRST_COMMENT, BOT_COMMENT],
    });
  });

  it('answers an id and url for "Approved" and ends the comments of #412 with it, authored by the stand-in for the App', async () => {
    const issues = story();

    const posted = await issues.comment(412, "Approved");
    const { comments } = await issues.comments(412);

    expect({ posted, last: comments.at(-1), count: comments.length }).toEqual({
      posted: { id: 3, url: expect.any(String) },
      last: {
        id: 3,
        author: LORE_APP,
        body: "Approved",
        createdAt: NOW,
        updatedAt: NOW,
      },
      count: 3,
    });
  });

  it("adds the label ready to #412 once, though it is added twice", async () => {
    const issues = story();

    const first = await issues.addLabels(412, ["ready"]);

    await issues.addLabels(412, ["ready"]);

    expect({ first, labels: await labelsOf(issues) }).toEqual({
      first: { ok: true },
      labels: ["lore-managed", "ready"],
    });
  });

  it("removes only the label ready from #412", async () => {
    const issues = story();

    await issues.addLabels(412, ["ready", "needs review"]);
    const removed = await issues.removeLabel(412, "ready");

    expect({ removed, labels: await labelsOf(issues) }).toEqual({
      removed: { ok: true },
      labels: ["lore-managed", "needs review"],
    });
  });

  it("replaces the labels of #412 with a and b and closes it, listing it with closed #413 for state all", async () => {
    const issues = story();

    await issues.update(412, { labels: ["a", "b"], state: "closed" });

    expect((await issues.list({ state: "all" })).issues).toEqual([
      {
        repo: "acme/payments",
        number: 412,
        title: "Retry webhooks",
        state: "closed",
        labels: ["a", "b"],
      },
      {
        repo: "acme/payments",
        number: 413,
        title: "Dedupe webhooks",
        state: "closed",
        labels: [],
      },
    ]);
  });

  it("answers canWrite true for the write and admin collaborators, false for read, none and a login the seed lacks", async () => {
    const issues = story();

    expect({
      write: await issues.canWrite("octocat"),
      admin: await issues.canWrite("root"),
      read: await issues.canWrite("ana"),
      none: await issues.canWrite("ghost"),
      stranger: await issues.canWrite("stranger"),
    }).toEqual({
      write: true,
      admin: true,
      read: false,
      none: false,
      stranger: false,
    });
  });

  it("refuses comments, comment, addLabels, removeLabel and update on issue #999 as not_found", async () => {
    const issues = story();

    expect({
      comments: await refusalOf(issues.comments(999)),
      comment: await refusalOf(issues.comment(999, "Approved")),
      addLabels: await refusalOf(issues.addLabels(999, ["ready"])),
      removeLabel: await refusalOf(issues.removeLabel(999, "ready")),
      update: await refusalOf(issues.update(999, { state: "closed" })),
    }).toMatchObject({
      comments: { code: "not_found", status: 404 },
      comment: { code: "not_found", status: 404 },
      addLabels: { code: "not_found", status: 404 },
      removeLabel: { code: "not_found", status: 404 },
      update: { code: "not_found", status: 404 },
    });
  });

  it("refuses comment, addLabels and removeLabel with insufficient_scope for a read-only token, which still reads comments and canWrite", async () => {
    const issues = story(["read"]);

    expect({
      comment: await refusalOf(issues.comment(412, "Approved")),
      addLabels: await refusalOf(issues.addLabels(412, ["ready"])),
      removeLabel: await refusalOf(issues.removeLabel(412, "lore-managed")),
      comments: (await issues.comments(412)).comments.length,
      canWrite: await issues.canWrite("octocat"),
    }).toMatchObject({
      comment: { code: "insufficient_scope", status: 403 },
      addLabels: { code: "insufficient_scope", status: 403 },
      removeLabel: { code: "insufficient_scope", status: 403 },
      comments: 2,
      canWrite: true,
    });
  });
});
