import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { IssueRef } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";

const asked: Array<{ repo: string; filter: object }> = [];

const ISSUE: IssueRef = {
  repo: "acme/app",
  number: 5,
  title: "Broken login",
  state: "open",
  labels: ["bug"],
  url: "https://github.com/acme/app/issues/5",
  author: "alice",
  body: "Cannot sign in",
};

vi.mock("../../../outbound/project-boot.js", () => ({
  projectFor: async (repo: string) => ({
    issues: {
      list: async (filter: object) => {
        asked.push({ repo, filter });

        enforceTrue(repo !== "acme/down", Error, "GitHub is down");

        return [{ ...ISSUE, repo }];
      },
    },
  }),
}));

import { buildServer } from "../../../app/build-server.js";
import {
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { searchOnboardedIssues } from "./issue-search.js";

const originalEnv = { ...process.env };

const repoRow = (fullName: string) => ({
  id: fullName,
  owner: fullName.split("/")[0],
  name: fullName.split("/")[1],
  full_name: fullName,
  onboarded_at: new Date("2026-08-01T00:00:00Z"),
  settings: {},
  outcome_stats: {},
  task_count: 0,
  active_agents: 0,
});

function poolOf(...fullNames: string[]) {
  const pool = makePool();

  pool.query
    .mockResolvedValueOnce({ rows: fullNames.map(repoRow) })
    .mockResolvedValueOnce({ rows: [{ total: fullNames.length }] });

  return pool;
}

const search = (query: string, pool = poolOf("acme/app", "acme/web")) =>
  buildServer(() => pool as never).inject({
    method: "GET",
    url: `/api/issues${query}`,
    headers: AUTH,
  });

describe("GET /api/issues", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    asked.length = 0;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("answers 400 and reads no repository when neither labels nor creator is given", async () => {
    const res = await search("?state=all");

    expect({ status: res.statusCode, asked }).toEqual({
      status: 400,
      asked: [],
    });
  });

  it("lists the open issues labelled bug of every onboarded repository", async () => {
    const res = await search("?labels=bug,p1");

    expect({ status: res.statusCode, asked }).toEqual({
      status: 200,
      asked: [
        { repo: "acme/app", filter: { state: "open", labels: ["bug", "p1"] } },
        { repo: "acme/web", filter: { state: "open", labels: ["bug", "p1"] } },
      ],
    });
  });

  it("answers each issue with its repo, author alice and body", async () => {
    const res = await search("?creator=alice&state=all", poolOf("acme/app"));

    expect(res.result).toEqual({
      issues: [
        {
          repo: "acme/app",
          number: 5,
          title: "Broken login",
          state: "open",
          labels: ["bug"],
          url: "https://github.com/acme/app/issues/5",
          author: "alice",
          body: "Cannot sign in",
        },
      ],
      failed: [],
    });
  });

  it("names acme/down in failed and still answers the issues of acme/app", async () => {
    const res = await search("?creator=alice", poolOf("acme/app", "acme/down"));

    expect(res.result).toMatchObject({
      issues: [{ repo: "acme/app", number: 5 }],
      failed: [{ repo: "acme/down", reason: "GitHub is down" }],
    });
  });

  it("answers 400 for state merged", async () => {
    const res = await search("?creator=alice&state=merged");

    expect({ status: res.statusCode, asked }).toEqual({
      status: 400,
      asked: [],
    });
  });
});

describe("searchOnboardedIssues", () => {
  it("reads only the repositories on the sign-in list of the caller, by lower-case name", async () => {
    const pool = poolOf("acme/app");

    await searchOnboardedIssues(
      pool as never,
      ["Acme/App"],
      { state: "open" },
      async () => [],
    );

    expect(pool.query.mock.calls[0][1]).toEqual([1000, 0, ["acme/app"]]);
  });
});
