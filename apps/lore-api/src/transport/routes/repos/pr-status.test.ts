import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

vi.mock("../../../outbound/github-client.js", () => ({
  fetchPrStatus: vi.fn(),
}));

const GHOST = "re-cinq/ghost";

vi.mock("../../../outbound/project-boot.js", () => ({
  projectFor: async (repo: string) => ({
    settings: {
      record: async () => (repo === GHOST ? null : { fullName: repo }),
    },
  }),
}));

import { fetchPrStatus } from "../../../outbound/github-client.js";

const originalEnv = { ...process.env };
const get = (url: string) =>
  buildServer(() => makePool() as never).inject({
    method: "GET",
    url,
    headers: AUTH,
  });

describe("GET /api/pr-status", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("returns the PR status for a valid repo and pr_number", async () => {
    vi.mocked(fetchPrStatus).mockResolvedValue({ state: "open" } as any);
    const res = await get("/api/pr-status?repo=o/r&pr_number=5");

    expect(vi.mocked(fetchPrStatus).mock.calls[0]?.slice(0, 2)).toEqual([
      "o/r",
      5,
    ]);
    expect(res.result).toEqual({ state: "open" });
  });

  it("returns 424 when GitHub is not configured", async () => {
    vi.mocked(fetchPrStatus).mockResolvedValue(null as any);
    const res = await get("/api/pr-status?repo=o/r&pr_number=5");

    expect(res.statusCode).toBe(424);
  });

  it("returns 400 when repo is not owner/name", async () => {
    const res = await get("/api/pr-status?repo=notarepo&pr_number=5");

    expect(res.statusCode).toBe(400);
  });

  it("returns 400 when pr_number is missing", async () => {
    const res = await get("/api/pr-status?repo=o/r");

    expect(res.statusCode).toBe(400);
  });

  it("returns 400 when pr_number is not an integer", async () => {
    const res = await get("/api/pr-status?repo=o/r&pr_number=abc");

    expect(res.statusCode).toBe(400);
  });

  it("returns 500 when fetchPrStatus throws", async () => {
    vi.mocked(fetchPrStatus).mockRejectedValue(new Error("gh boom"));
    const res = await get("/api/pr-status?repo=o/r&pr_number=5");

    expect(res.statusCode).toBe(500);
  });

  it("returns 404 without reading GitHub for a repo that is not onboarded", async () => {
    const res = await get(`/api/pr-status?repo=${GHOST}&pr_number=5`);

    expect({
      status: res.statusCode,
      reads: vi.mocked(fetchPrStatus).mock.calls.length,
    }).toEqual({ status: 404, reads: 0 });
  });
});
