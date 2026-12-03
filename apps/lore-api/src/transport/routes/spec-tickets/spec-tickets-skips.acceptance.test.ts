import Hapi from "@hapi/hapi";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../outbound/project-boot.js", () => ({ projectFor: vi.fn() }));

import { projectFor } from "../../../outbound/project-boot.js";
import { loopProject, ONBOARDED } from "../loops/loop-project.fixtures.js";
import type { FloorRunPageOf } from "../floor/floor-runs.js";
import { specTicketsRoute } from "./spec-tickets.js";

const FIXED_NOW_MS = Date.parse("2026-11-27T12:00:00.000Z");

describe("GET /api/repos/{owner}/{repo}/spec-tickets skipped merges", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it.extend({ spec: "specs/spec-tickets/spec.md#FR46" })(
    "lists a skipped merge under recent with its reason",
    async () => {
      vi.useFakeTimers({ now: FIXED_NOW_MS, toFake: ["Date"] });
      vi.mocked(projectFor).mockResolvedValue(loopProject(ONBOARDED));

      const server = serve(
        async () => ({ runs: [], next_cursor: null }),
        async () => [
          {
            repo: "re-cinq/lore",
            prNumber: 5,
            prUrl: "https://github.com/re-cinq/lore/pull/5",
            title: "Add billing spec",
            reason: "not_default_branch",
            detail: "merged into develop, the default branch is main",
            createdAt: "2026-11-27T10:00:00.000Z",
          },
        ],
      );

      const response = await server.inject(
        "/api/repos/re-cinq/lore/spec-tickets",
      );
      const body = JSON.parse(response.payload) as {
        recent: Array<{
          ref: string;
          url: string | null;
          state: string;
          blocked: string | null;
          run_id: string | null;
        }>;
      };

      expect({
        status: response.statusCode,
        recent: body.recent.map((row) => ({
          ref: row.ref,
          url: row.url,
          state: row.state,
          blocked: row.blocked,
          runId: row.run_id,
        })),
      }).toEqual({
        status: 200,
        recent: [
          {
            ref: "#5",
            url: "https://github.com/re-cinq/lore/pull/5",
            state: "skipped",
            blocked: "merged into develop, the default branch is main",
            runId: null,
          },
        ],
      });
    },
  );
});

function serve(
  pageOf: FloorRunPageOf,
  readSkips: (repo: string, since: string) => Promise<unknown[]>,
) {
  const server = Hapi.server();

  server.auth.scheme("stub", () => ({
    authenticate: (_r, h) => h.authenticated({ credentials: {} }),
  }));
  server.auth.strategy("bearer-scope", "stub");
  server.auth.default("bearer-scope");
  const buildRoute = specTicketsRoute as (
    pages: FloorRunPageOf,
    skips: (repo: string, since: string) => Promise<unknown[]>,
  ) => ReturnType<typeof specTicketsRoute>;

  server.route(buildRoute(pageOf, readSkips));

  return server;
}
