import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { IssueRef } from "@re-cinq/lore-shared";

const asked: object[] = [];

const LISTED: IssueRef = {
  repo: "acme/app",
  number: 5,
  title: "Broken login",
  state: "open",
  labels: ["bug"],
  url: "https://github.com/acme/app/issues/5",
  author: "alice",
  pullRequest: false,
};

vi.mock("../../../outbound/project-boot.js", () => ({
  projectFor: async () => ({
    issues: {
      list: async (filter: object) => {
        asked.push({ list: filter });

        return [LISTED];
      },
    },
  }),
}));

import { buildServer } from "../../../app/build-server.js";
import { repoDeclarationOf } from "../../http/repo-declaration.js";
import { stationDataRoutes } from "./station-data.js";
import {
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };
const list = (query: string) =>
  buildServer(() => makePool() as never).inject({
    method: "GET",
    url: `/api/repos/acme/app/issues?${query}`,
    headers: AUTH,
  });

describe("GET /api/repos/{owner}/{repo}/issues detail and creator", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    asked.length = 0;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("passes creator alice and state all to the project issue list", async () => {
    await list("creator=alice&state=all");

    expect(asked).toEqual([{ list: { state: "all", creator: "alice" } }]);
  });

  it("answers rows with no author and no pullRequest key without detail", async () => {
    const res = await list("state=open");

    expect(res.result).toEqual({
      issues: [
        {
          repo: "acme/app",
          number: 5,
          title: "Broken login",
          state: "open",
          labels: ["bug"],
          url: "https://github.com/acme/app/issues/5",
        },
      ],
    });
  });

  it("adds a null body and the author alice to each row for detail true", async () => {
    const res = await list("detail=true");

    expect(res.result).toEqual({
      issues: [
        {
          repo: "acme/app",
          number: 5,
          title: "Broken login",
          state: "open",
          labels: ["bug"],
          url: "https://github.com/acme/app/issues/5",
          body: null,
          author: "alice",
        },
      ],
    });
  });

  it("answers 400 for detail yes", async () => {
    const res = await list("detail=yes");

    expect({ status: res.statusCode, asked }).toEqual({
      status: 400,
      asked: [],
    });
  });

  it("declares the list with the station-service guard at read level, so a minted token reaches onboarded repositories only", () => {
    const route = stationDataRoutes(() => null).find(
      ({ method, path }) =>
        method === "GET" && path === "/api/repos/{owner}/{repo}/issues",
    );

    expect(
      repoDeclarationOf({ route: { settings: route?.options as never } }),
    ).toEqual({
      level: "read",
      source: { from: "path" },
      mintedOnboarded: true,
    });
  });
});
