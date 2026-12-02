import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { afterEach, describe, expect, it, vi } from "vitest";

const record = vi.hoisted(() => vi.fn());

vi.mock("../outbound/project-boot.js", () => ({ projectFor: vi.fn() }));
vi.mock("@re-cinq/lore-shared/db/pg-pool.js", () => ({ getPool: () => ({}) }));
vi.mock(
  "@re-cinq/lore-shared/project/spec-tickets-skips/spec-tickets-skips-pg.js",
  () => ({
    PgSpecTicketsSkips: class {
      record = record;
    },
  }),
);

import { projectFor } from "../outbound/project-boot.js";
import { recordedPlanFloor } from "@re-cinq/lore-shared/floor/recorded-plan-floor.js";
import type { SpecTicketsDeps } from "@re-cinq/lore-shared/spec-tickets/floor-spec-tickets.js";
import {
  floorSpecTicketsHandlers,
  floorSpecTicketsProductionDeps,
} from "./floor-spec-tickets-handlers.js";

const MERGED = {
  repo: "acme/widgets",
  pr_number: 7,
  merged: true,
  base_ref: "main",
  merge_commit_sha: "abc123",
  branch: "lore/feature-planning/p1",
};

describe("floorSpecTicketsHandlers refusing to record a skip", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("records no skip and rejects for acme/widgets#7 when its changed files cannot be read", async () => {
    const { logged, recordedSkips, started, run } = withRecordedSkips({
      changedFiles: async () => {
        throw new Error("GitHub 502");
      },
    });

    await expect(run(MERGED)).rejects.toThrow("GitHub 502");
    expect({ started: started(), recordedSkips, logged }).toEqual({
      started: [],
      recordedSkips: [],
      logged: [],
    });
  });

  it("records no skip for a close of acme/widgets#7 whose pr_number is the string 7", async () => {
    const { logged, recordedSkips, run } = withRecordedSkips({});

    await run({ ...MERGED, merged: false, pr_number: "7" });

    expect({ recordedSkips, logged }).toEqual({
      recordedSkips: [],
      logged: [],
    });
  });
});

describe("floorSpecTicketsProductionDeps.recordSkip", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("records acme/widgets#7 with a built link and the title #7 when the pull request cannot be read", async () => {
    vi.mocked(projectFor).mockResolvedValue({
      pulls: {
        get: async () => {
          throw new Error("GitHub 502");
        },
      },
    } as never);

    await floorSpecTicketsProductionDeps.recordSkip?.({
      reason: "no_spec_changed",
      repo: "acme/widgets",
      prNumber: 7,
    });

    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: "acme/widgets",
        prNumber: 7,
        title: "#7",
        prUrl: expect.stringContaining("acme/widgets/pull/7"),
        reason: "no_spec_changed",
        detail: "no spec changed",
      }),
    );
  });
});

function withRecordedSkips(overrides: Partial<SpecTicketsDeps>) {
  const recorded = recordedPlanFloor();
  const logged: string[] = [];
  const recordedSkips: unknown[] = [];

  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });

  const handlers = floorSpecTicketsHandlers({
    tickets: async (repo: string): Promise<SpecTicketsDeps> => ({
      floor: recorded.floor,
      runs: new FloorRuns(repo, recorded.floor),
      loopOn: async () => true,
      defaultBranch: async () => "main",
      changedFiles: async () => [{ path: "specs/a/spec.md", patch: null }],
      readSpec: async () => "| Status | In Progress |",
      openRuns: async () => [],
      ...overrides,
    }),
    recordSkip: async (skip) => {
      recordedSkips.push(skip);
    },
  });

  return {
    logged,
    recordedSkips,
    started: () =>
      recorded.requests.filter(({ path }) => path.endsWith("/start")),
    run: async (event: Record<string, unknown>) => {
      await handlers.get("github.pull_request.closed")?.(event);
    },
  };
}
