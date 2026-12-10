import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const asked: object[] = [];

vi.mock("../../../outbound/project-boot.js", () => ({
  projectFor: async () => ({
    issues: {
      update: async (number: number, edit: object) => {
        asked.push({ update: number, edit });
      },
      list: async (filter: object) => {
        asked.push({ list: filter });

        return [];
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

const originalEnv = { ...process.env };
const inject = (method: "PATCH" | "GET", url: string, payload?: object) =>
  buildServer(() => makePool() as never).inject({
    method,
    url,
    headers: AUTH,
    payload,
  });

describe("station issue labels and state", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    asked.length = 0;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("passes labels ready and story and state closed to the update of #12", async () => {
    const res = await inject("PATCH", "/api/repos/acme/app/issues/12", {
      labels: ["ready", "story"],
      state: "closed",
    });

    expect({ status: res.statusCode, asked }).toEqual({
      status: 200,
      asked: [
        { update: 12, edit: { labels: ["ready", "story"], state: "closed" } },
      ],
    });
  });

  it("answers 400 and updates nothing for the state merged", async () => {
    const res = await inject("PATCH", "/api/repos/acme/app/issues/12", {
      state: "merged",
    });

    expect({ status: res.statusCode, asked }).toEqual({
      status: 400,
      asked: [],
    });
  });

  it("lists every issue of acme/app for state all", async () => {
    const res = await inject("GET", "/api/repos/acme/app/issues?state=all");

    expect({ status: res.statusCode, asked }).toEqual({
      status: 200,
      asked: [{ list: { state: "all" } }],
    });
  });
});
