import { createServer, type AddressInfo, type Server } from "node:net";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { InMemoryFloorRuns } from "@re-cinq/lore-shared/project/runs/runs-memory.js";
import { afterEach, describe, expect, it } from "vitest";
import { metrics } from "@opentelemetry/api";
import {
  startPrometheusMetrics,
  type PrometheusMetrics,
} from "@re-cinq/lore-shared/otel/prometheus-metrics.js";
import { IssueCollection } from "@re-cinq/lore-shared/project/issues/issues.js";
import type { GitHubPort } from "@re-cinq/lore-shared/project/lib/github-port.js";
import { mapGitHubEvent } from "@re-cinq/lore-shared/project/events/github-map.js";
import { loopMergeHandlers, withProjectIssues } from "./loop-merge-handlers.js";

interface IssueEventRecord {
  event: string;
  label?: string;
  createdAt: string;
}

type PullOutcome = "merged" | "closed";

describe("lore_ticket_lead_time_seconds acceptance", () => {
  let activeMetrics: PrometheusMetrics | undefined;

  afterEach(async () => {
    await activeMetrics?.stop();
    activeMetrics = undefined;
    metrics.disable();
  });

  it.extend({ spec: "specs/implementation-loop/spec.md#FR23.1" })(
    "records queued to pr and pr to merged and total lead time for a merged loop pull request and ignores other branches",
    async () => {
      const port = await startMetrics();
      const closePull = createMergeHandler(singlePriorityEvent());

      await closePull(
        closedPull(101, "lore/implementation-loop/issue-42", "merged"),
      );
      await closePull(closedPull(102, "feature/unrelated", "merged"));
      await closePull(
        closedPull(103, "lore/implementation-loop/issue-41", "closed"),
      );
      const body = await fetchMetrics(port);

      expect(leadTimeSeries(body, "github.com/acme/app")).toEqual({
        queued_to_pr: { count: 1, sum: 7200 },
        pr_to_merged: { count: 1, sum: 7200 },
        total: { count: 1, sum: 14400 },
      });
      expect(body).toContain("# TYPE lore_ticket_lead_time_seconds histogram");
    },
  );

  it.extend({ spec: "specs/implementation-loop/spec.md#FR23.2" })(
    "uses the last priority label event before the pull request opened and records nothing when none exists",
    async () => {
      const port = await startMetrics();
      const closePull = createMergeHandler(relabelledAndPlainEvents());

      await closePull(
        closedPull(104, "lore/implementation-loop/issue-43", "merged"),
      );
      await closePull(
        closedPull(105, "lore/implementation-loop/issue-44", "merged"),
      );
      const body = await fetchMetrics(port);

      expect(leadTimeSeries(body, "github.com/acme/app")).toEqual({
        queued_to_pr: { count: 1, sum: 7200 },
        pr_to_merged: { count: 1, sum: 7200 },
        total: { count: 1, sum: 14400 },
      });
    },
  );

  it("records no lead time and still settles the ticket when the issue event lookup fails", async () => {
    const port = await startMetrics();
    const settled: string[] = [];
    const base = settleDeps();
    const handlers = loopMergeHandlers({
      settle: {
        ...base,
        tasks: {
          ...base.tasks,
          setStatusIf: async (id: string, _from: string, to: string) => {
            settled.push(`${id}:${to}`);

            return true;
          },
        },
      },
      listIssueEvents: async () => {
        throw new Error("github 502");
      },
    });

    await handlers.get("github.pull_request.closed")!(
      closedPull(106, "lore/implementation-loop/issue-42", "merged"),
    );
    const body = await fetchMetrics(port);

    expect(leadTimeSeries(body, "github.com/acme/app")).toEqual({});
    expect(settled).toEqual(["task-42:merged"]);
  });

  it("records no lead time when the issue event lookup answers something that is not an event list", async () => {
    const port = await startMetrics();
    const handlers = loopMergeHandlers({
      settle: settleDeps(),
      listIssueEvents: async () =>
        ({ message: "Not Found" }) as unknown as readonly IssueEventRecord[],
    });

    await handlers.get("github.pull_request.closed")!(
      closedPull(107, "lore/implementation-loop/issue-42", "merged"),
    );
    const body = await fetchMetrics(port);

    expect(leadTimeSeries(body, "github.com/acme/app")).toEqual({});
  });

  it("records no lead time when the pull request timestamps are missing or malformed", async () => {
    const closePull = createMergeHandler(singlePriorityEvent());
    const params = closedPull(
      108,
      "lore/implementation-loop/issue-42",
      "merged",
    );
    const port = await startMetrics();

    await closePull({ ...params, created_at: "not-a-date" });
    await closePull({ ...params, merged_at: "yesterday-ish" });
    await closePull({ ...params, created_at: null });
    await closePull({ ...params, merged_at: undefined });
    await closePull({ ...params, created_at: 1_764_237_600_000 });
    const body = await fetchMetrics(port);

    expect(leadTimeSeries(body, "github.com/acme/app")).toEqual({});
  });

  it("records no lead time from priority labels removed, added after the pull request opened, or on a branch that only resembles a loop branch", async () => {
    const port = await startMetrics();
    const closePull = createMergeHandler(
      new Map([
        [
          45,
          [
            labeledEvent("priority:high", "2026-11-27T08:00:00.000Z"),
            {
              event: "unlabeled",
              label: "priority:high",
              createdAt: "2026-11-27T09:00:00.000Z",
            },
            {
              event: "unlabeled",
              label: "priority:low",
              createdAt: "2026-11-27T08:30:00.000Z",
            },
            labeledEvent("priority:high", "2026-11-27T11:00:00.000Z"),
            { event: "labeled", createdAt: "2026-11-27T07:00:00.000Z" },
          ],
        ],
        [42, [labeledEvent("priority:high", "2026-11-27T08:00:00.000Z")]],
      ]),
    );

    await closePull(
      closedPull(109, "lore/implementation-loop/issue-45", "merged"),
    );
    await closePull(
      closedPull(110, "lore/implementation-loop/issue-42/extra", "merged"),
    );
    await closePull(
      closedPull(111, "x/lore/implementation-loop/issue-42", "merged"),
    );
    const body = await fetchMetrics(port);

    expect(leadTimeSeries(body, "github.com/acme/app")).toEqual({});
  });

  it("records no lead time and skips settling when merged is not the boolean true", async () => {
    const settled: string[] = [];
    const base = settleDeps();
    const handlers = loopMergeHandlers({
      settle: {
        ...base,
        tasks: {
          ...base.tasks,
          setStatusIf: async (id: string, _from: string, to: string) => {
            settled.push(`${id}:${to}`);

            return true;
          },
        },
      },
      listIssueEvents: async (_repo: string, issueNumber: number) =>
        singlePriorityEvent().get(issueNumber) ?? [],
    });
    const closePull = handlers.get("github.pull_request.closed")!;
    const params = closedPull(
      112,
      "lore/implementation-loop/issue-42",
      "merged",
    );
    const port = await startMetrics();

    await closePull({ ...params, merged: "yes" });
    await closePull({ ...params, merged: 1 });
    const body = await fetchMetrics(port);

    expect(leadTimeSeries(body, "github.com/acme/app")).toEqual({});
    expect(settled).toEqual([]);
  });

  it("reads issue events and settles the issue through the project issue port wired by withProjectIssues", async () => {
    const githubCalls: string[] = [];
    const handlers = loopMergeHandlers(
      withProjectIssues(settleDeps(), async (repo) => ({
        issues: new IssueCollection(repo, fakeProjectGitHub(githubCalls)),
      })),
    );
    const closePull = handlers.get("github.pull_request.closed")!;
    const params = closedPull(
      113,
      "lore/implementation-loop/issue-42",
      "merged",
    );
    const port = await startMetrics();

    await closePull({ ...params, body: "Closes #42\n\nLore-Task: task-42" });
    const body = await fetchMetrics(port);

    expect(leadTimeSeries(body, "github.com/acme/app")).toEqual({
      queued_to_pr: { count: 1, sum: 7200 },
      pr_to_merged: { count: 1, sum: 7200 },
      total: { count: 1, sum: 14400 },
    });
    expect(githubCalls).toEqual([
      "events:acme/app:42",
      "removeLabel:acme/app:42:lore:blocked",
      "comment:acme/app:42",
      "close:acme/app:42:completed",
    ]);
  });

  it("falls back to the earlier priority label when a later one is removed before the pull request opened", async () => {
    const port = await startMetrics();
    const closePull = createMergeHandler(
      new Map([
        [
          46,
          [
            labeledEvent("priority:high", "2026-11-27T08:00:00.000Z"),
            labeledEvent("priority:low", "2026-11-27T09:00:00.000Z"),
            {
              event: "unlabeled",
              label: "priority:low",
              createdAt: "2026-11-27T09:30:00.000Z",
            },
          ],
        ],
      ]),
    );

    await closePull(
      closedPull(114, "lore/implementation-loop/issue-46", "merged"),
    );
    const body = await fetchMetrics(port);

    expect(leadTimeSeries(body, "github.com/acme/app")).toEqual({
      queued_to_pr: { count: 1, sum: 7200 },
      pr_to_merged: { count: 1, sum: 7200 },
      total: { count: 1, sum: 14400 },
    });
  });

  it("counts a priority label placed at the very moment the pull request opened", async () => {
    const port = await startMetrics();
    const closePull = createMergeHandler(
      new Map([
        [47, [labeledEvent("priority:high", "2026-11-27T10:00:00.000Z")]],
      ]),
    );

    await closePull(
      closedPull(115, "lore/implementation-loop/issue-47", "merged"),
    );
    const body = await fetchMetrics(port);

    expect(leadTimeSeries(body, "github.com/acme/app")).toEqual({
      queued_to_pr: { count: 1, sum: 0 },
      pr_to_merged: { count: 1, sum: 7200 },
      total: { count: 1, sum: 7200 },
    });
  });

  it("records no lead time and still settles the ticket when no issue event lookup is wired", async () => {
    const port = await startMetrics();
    const settled: string[] = [];
    const base = settleDeps();
    const handlers = loopMergeHandlers({
      settle: {
        ...base,
        tasks: {
          ...base.tasks,
          setStatusIf: async (id: string, _from: string, to: string) => {
            settled.push(`${id}:${to}`);

            return true;
          },
        },
      },
    });

    await handlers.get("github.pull_request.closed")!(
      closedPull(116, "lore/implementation-loop/issue-42", "merged"),
    );
    const body = await fetchMetrics(port);

    expect(leadTimeSeries(body, "github.com/acme/app")).toEqual({});
    expect(settled).toEqual(["task-42:merged"]);
  });

  async function startMetrics(): Promise<number> {
    const port = await findFreePort();

    activeMetrics = startPrometheusMetrics({
      serviceName: "lore-stations",
      port,
    });

    return port;
  }
});

function singlePriorityEvent(): Map<number, IssueEventRecord[]> {
  return new Map([
    [42, [labeledEvent("priority:high", "2026-11-27T08:00:00.000Z")]],
  ]);
}

function relabelledAndPlainEvents(): Map<number, IssueEventRecord[]> {
  return new Map([
    [
      43,
      [
        labeledEvent("priority:low", "2026-11-27T06:00:00.000Z"),
        labeledEvent("priority:high", "2026-11-27T08:00:00.000Z"),
        {
          event: "unlabeled",
          label: "priority:low",
          createdAt: "2026-11-27T08:30:00.000Z",
        },
        labeledEvent("lore:blocked", "2026-11-27T09:00:00.000Z"),
        labeledEvent("priority:medium", "2026-11-27T11:00:00.000Z"),
      ],
    ],
    [44, [labeledEvent("bug", "2026-11-27T08:00:00.000Z")]],
  ]);
}

function labeledEvent(label: string, createdAt: string): IssueEventRecord {
  return { event: "labeled", label, createdAt };
}

function createMergeHandler(
  eventsByIssue: Map<number, IssueEventRecord[]>,
): (params: Record<string, unknown>) => Promise<void> {
  const deps = {
    settle: settleDeps(),
    listIssueEvents: async (_repo: string, issueNumber: number) =>
      eventsByIssue.get(issueNumber) ?? [],
  };
  const handlers = loopMergeHandlers(deps);

  return async (params) => {
    await handlers.get("github.pull_request.closed")!(params);
  };
}

function settleDeps() {
  return {
    runsOf: emptyRunsOf,
    tasks: {
      latestLoopTaskByIssue: async (_repo: string, issueNumber: number) => ({
        id: `task-${issueNumber}`,
        status: "completed",
      }),
      setStatusIf: async () => true,
      recordEvent: async () => {},
    },
    comment: async () => {},
    removeLabel: async () => {},
    closeIssue: async () => {},
    emitTick: async () => {},
  };
}

function emptyRunsOf(repo: string) {
  return Promise.resolve(new FloorRuns(repo, new InMemoryFloorRuns()));
}

function closedPull(
  number: number,
  branch: string,
  outcome: PullOutcome,
): Record<string, unknown> {
  const mapped = mapGitHubEvent(
    "pull_request",
    pullPayload(number, branch, outcome),
    `delivery-${number}`,
  );
  const closed = mapped.find(
    (entry) => entry.eventName === "github.pull_request.closed",
  );

  return closed?.params ?? {};
}

function pullPayload(number: number, branch: string, outcome: PullOutcome) {
  const merged = outcome === "merged";

  return {
    repository: { full_name: "acme/app" },
    action: "closed",
    pull_request: {
      number,
      merged,
      created_at: "2026-11-27T10:00:00.000Z",
      merged_at: merged ? "2026-11-27T12:00:00.000Z" : null,
      head: { ref: branch },
      base: { ref: "main" },
      body: `Lore-Task: task-${number}`,
    },
  };
}

async function fetchMetrics(port: number): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${port}/metrics`, {
    signal: AbortSignal.timeout(5_000),
  });

  return response.text();
}

function leadTimeSeries(
  metricsText: string,
  repo: string,
): Record<string, { count: number; sum: number }> {
  const series: Record<string, { count: number; sum: number }> = {};

  for (const line of metricsText.split("\n")) {
    recordMetricLine(line, repo, series);
  }

  return series;
}

const METRIC_LINE =
  /^lore_ticket_lead_time_seconds_(count|sum)\{([^}]*)\}\s+([0-9.eE+-]+)$/;

function recordMetricLine(
  line: string,
  repo: string,
  series: Record<string, { count: number; sum: number }>,
): void {
  const match = METRIC_LINE.exec(line);

  if (!match) {
    return;
  }
  const [, kind, rawLabels, rawValue] = match;
  const labels = parseLabels(rawLabels);

  if (labels.repo !== repo || !labels.phase) {
    return;
  }
  const phaseCounts = series[labels.phase] ?? { count: 0, sum: 0 };

  series[labels.phase] = {
    ...phaseCounts,
    [kind]: Number(rawValue),
  };
}

function parseLabels(rawLabels: string): Record<string, string> {
  const parsed: Record<string, string> = {};

  for (const match of rawLabels.matchAll(
    /([a-zA-Z_][a-zA-Z0-9_]*)="([^"]*)"/g,
  )) {
    parsed[match[1]] = match[2];
  }

  return parsed;
}

async function findFreePort(): Promise<number> {
  const probe = createServer();

  await listenOnEphemeralPort(probe);
  const { port } = probe.address() as AddressInfo;

  await closeTcpServer(probe);

  return port;
}

function listenOnEphemeralPort(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
}

function closeTcpServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

function fakeProjectGitHub(calls: string[]): GitHubPort {
  return {
    name: "fake",
    isConfigured: () => true,
    listIssues: async () => [],
    getIssue: async () => null,
    getFileContent: async () => null,
    listDirectory: async () => [],
    listTree: async () => [],
    getDefaultBranch: async () => "main",
    branchHeadSha: async () => "abc123",
    listBranchHistory: async () => [],
    listTrackerActivity: async () => [],
    listReleases: async () => [],
    listHooks: async () => [],
    listTags: async () => [],
    getIssueLabels: async () => [],
    listOpenBlockers: async () => [],
    createIssue: async (repo, title, _body, labels) => ({
      repo,
      number: 1,
      title,
      state: "open",
      labels: labels ?? [],
    }),
    listLabels: async () => [],
    createLabels: async () => {},
    addSubIssue: async () => {},
    updateIssue: async () => {},
    commentOnIssue: async (repo, number) => {
      calls.push(`comment:${repo}:${number}`);

      return { id: 1, url: "" };
    },
    listIssueComments: async () => [],
    listEveryIssueComment: async () => [],
    permissionOfLogin: async () => "none",
    listIssueEvents: async (repo, number) => {
      calls.push(`events:${repo}:${number}`);

      return singlePriorityEvent().get(number) ?? [];
    },
    listLinkedPullRequests: async () => [],
    updateIssueComment: async () => {},
    closeIssue: async (repo, number, reason) => {
      calls.push(`close:${repo}:${number}:${reason ?? "completed"}`);
    },
    addIssueLabel: async () => {},
    removeIssueLabel: async (repo, number, label) => {
      calls.push(`removeLabel:${repo}:${number}:${label}`);
    },
    createBranch: async () => {},
    commitFile: async () => {},
    upsertCheckRun: async () => {},
    repository: async () => ({ defaultBranch: "main", visibility: "public" }),
    compareRefs: async () => ({ ahead: 0, behind: 0, files: [] }),
    commitFiles: async () => [],
    commitInfo: async (_repo, sha) => ({ sha, message: "", parents: [] }),
    createBranchAt: async (_repo, name, sha) => ({ name, sha }),
    resetBranch: async (_repo, name, sha) => ({ name, sha }),
    commitChanges: async () => ({ sha: "" }),
  };
}
