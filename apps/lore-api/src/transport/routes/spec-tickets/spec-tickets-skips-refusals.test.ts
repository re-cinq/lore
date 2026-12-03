import Hapi from "@hapi/hapi";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../outbound/project-boot.js", () => ({ projectFor: vi.fn() }));

import { projectFor } from "../../../outbound/project-boot.js";
import { loopProject, ONBOARDED } from "../loops/loop-project.fixtures.js";
import type { SeedRepo } from "@re-cinq/lore-shared/project/settings/settings-memory.js";
import type { FloorRunPageOf } from "../floor/floor-runs.js";
import { specTicketsRoute, type ReadSkips } from "./spec-tickets.js";

const NO_RUNS: FloorRunPageOf = async () => ({ runs: [], next_cursor: null });

function serve(readSkips: ReadSkips) {
  const server = Hapi.server();

  server.auth.scheme("stub", () => ({
    authenticate: (_r, h) => h.authenticated({ credentials: {} }),
  }));
  server.auth.strategy("bearer-scope", "stub");
  server.auth.default("bearer-scope");
  server.route(specTicketsRoute(NO_RUNS, readSkips));

  return server;
}

function onboarded(repos: SeedRepo[]) {
  vi.mocked(projectFor).mockResolvedValue(loopProject(repos));
}

describe("GET /api/repos/{owner}/{repo}/spec-tickets skipped merges refusals", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("answers 404 for re-cinq/lore when it is not onboarded without reading its skipped merges", async () => {
    const asked: string[] = [];

    onboarded([]);

    const res = await serve(async (repo) => {
      asked.push(repo);

      return [];
    }).inject("/api/repos/re-cinq/lore/spec-tickets");

    expect({ status: res.statusCode, asked }).toEqual({
      status: 404,
      asked: [],
    });
  });

  it("reads skipped merges of re-cinq/lore only, from seven days back, when re-cinq/lore is asked for", async () => {
    vi.useFakeTimers({
      now: Date.parse("2026-11-27T12:00:00.000Z"),
      toFake: ["Date"],
    });
    const asked: Array<{ repo: string; since: string }> = [];

    onboarded(ONBOARDED);

    await serve(async (repo, since) => {
      asked.push({ repo, since });

      return [];
    }).inject("/api/repos/re-cinq/lore/spec-tickets");

    expect(asked).toEqual([
      { repo: "re-cinq/lore", since: "2026-11-20T12:00:00.000Z" },
    ]);
  });

  it("answers 500, not an empty recent, when the skipped merges store fails for re-cinq/lore", async () => {
    onboarded(ONBOARDED);

    const res = await serve(async () => {
      throw new Error("connection refused");
    }).inject("/api/repos/re-cinq/lore/spec-tickets");

    expect(res.statusCode).toBe(500);
  });
});
