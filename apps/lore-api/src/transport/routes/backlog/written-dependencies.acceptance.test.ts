import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("../../../outbound/project-boot.js", () => ({ projectFor: vi.fn() }));

import { buildServer } from "../../../app/build-server.js";
import { projectFor } from "../../../outbound/project-boot.js";
import {
  backlogProject,
  type IssueDoubles,
} from "./backlog-project.fixtures.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };

const enabledRepo = {
  rows: [{ settings: { implementation_loop: { enabled: true } } }],
};

interface IssueOptions {
  state?: "open" | "closed";
  labels?: string[];
  createdAt?: string;
  body?: string;
}

const issueRecord = (number: number, options: IssueOptions = {}) => ({
  repo: "re-cinq/lore",
  number,
  title: `Ticket ${number}`,
  body: options.body ?? "",
  state: options.state ?? "open",
  labels: options.labels ?? [],
  url: `https://gh/i/${number}`,
  createdAt: options.createdAt ?? "2026-08-01T00:00:00Z",
});

async function readBacklog(issues: IssueDoubles) {
  const pool = makePool();

  pool.query.mockResolvedValueOnce(enabledRepo).mockResolvedValue({ rows: [] });
  vi.mocked(projectFor).mockResolvedValue(
    backlogProject({ issues, pulls: { list: async () => [] } }),
  );

  const res = await buildServer(() => pool as never).inject({
    method: "GET",
    url: "/api/repos/re-cinq/lore/implementation-loop",
    headers: AUTH,
  });

  return JSON.parse(res.payload);
}

describe("backlog written dependencies", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("holds queued #9 with waits_on_blockers naming #7 when #9 says Depends on #7 and #7 is open while #8 is closed", async () => {
    const byNumber = new Map([
      [7, issueRecord(7, { createdAt: "2026-07-31T00:00:00Z" })],
      [
        8,
        issueRecord(8, { state: "closed", createdAt: "2026-07-31T00:00:00Z" }),
      ],
    ]);
    const loop = await readBacklog({
      list: async () => [
        issueRecord(9, {
          labels: ["priority:high"],
          body: ["Depends on #7", "Needs #8"].join("\n"),
        }),
      ],
      get: async (n: number) => byNumber.get(n) ?? null,
      openBlockers: async () => [],
    });

    expect(loop.next).toMatchObject([
      {
        issue_number: 9,
        hold: {
          kind: "waits_on_blockers",
          message: "Waits on #7, which is still open.",
        },
      },
    ]);
  });

  it("holds queued #9 on open queued #7 while leaving #7 unheld", async () => {
    const depSeven = issueRecord(7, {
      labels: ["priority:low"],
      createdAt: "2026-08-02T00:00:00Z",
    });
    const loop = await readBacklog({
      list: async () => [
        issueRecord(9, {
          labels: ["priority:high"],
          body: "Depends on #7",
        }),
        depSeven,
      ],
      get: async (n: number) => (n === 7 ? depSeven : null),
      openBlockers: async () => [],
    });

    expect(loop.next).toMatchObject([
      {
        issue_number: 9,
        hold: {
          kind: "waits_on_blockers",
          message: "Waits on #7, which is still open.",
        },
      },
      { issue_number: 7, hold: null },
    ]);
  });

  it("combines GitHub blocked-by #4 and written dependency #7 once each when both are open", async () => {
    const byNumber = new Map([
      [4, issueRecord(4, { createdAt: "2026-07-30T00:00:00Z" })],
      [7, issueRecord(7, { createdAt: "2026-07-31T00:00:00Z" })],
    ]);
    const loop = await readBacklog({
      list: async () => [
        {
          ...issueRecord(9, {
            labels: ["priority:high"],
            body: "Depends on #4 and #7",
          }),
          blockedByCount: 1,
        },
      ],
      get: async (n: number) => byNumber.get(n) ?? null,
      openBlockers: async (n: number) => (n === 9 ? [4] : []),
    });

    expect(loop.next).toMatchObject([
      {
        issue_number: 9,
        hold: {
          kind: "waits_on_blockers",
          message: "Waits on #4, #7, which are still open.",
        },
      },
    ]);
  });
  it("holds queued #9 on #7 when GitHub fails to answer for #7, counting the unreadable dependency as open", async () => {
    const loop = await readBacklog({
      list: async () => [
        issueRecord(9, { labels: ["priority:high"], body: "Depends on #7" }),
      ],
      get: async () => {
        throw new Error("GitHub 502");
      },
      openBlockers: async () => [],
    });

    expect(loop.next).toMatchObject([
      {
        issue_number: 9,
        hold: {
          kind: "waits_on_blockers",
          message: "Waits on #7, which is still open.",
        },
      },
    ]);
  });

  it("holds queued #9 on #7 when GitHub answers for #7 with something that is not an issue", async () => {
    const loop = await readBacklog({
      list: async () => [
        issueRecord(9, { labels: ["priority:high"], body: "Depends on #7" }),
      ],
      get: async () => ({ message: "Not Found" }),
      openBlockers: async () => [],
    });

    expect(loop.next).toMatchObject([
      {
        issue_number: 9,
        hold: {
          kind: "waits_on_blockers",
          message: "Waits on #7, which is still open.",
        },
      },
    ]);
  });
});
