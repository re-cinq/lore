import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordedPlanFloor } from "@re-cinq/lore-shared/floor/recorded-plan-floor.js";
import type { SpecTicketsDeps } from "@re-cinq/lore-shared/spec-tickets/floor-spec-tickets.js";
import { floorSpecTicketsHandlers } from "./floor-spec-tickets-handlers.js";

const MERGE_EVENT = {
  repo: "owner/name",
  pr_number: 5,
  merged: true,
  base_ref: "main",
  merge_commit_sha: "abc123",
  branch: "lore/feature-planning/p1",
};

describe("floorSpecTicketsHandlers skip reasons", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.extend({ spec: "specs/spec-tickets/spec.md#FR41" })(
    "reports not_merged when owner/name#5 closed without a merge",
    async () => {
      const recordedSkips: unknown[] = [];
      const { logged, started, run } = captureSkip({}, async (skip) => {
        recordedSkips.push(skip);
      });

      await run({ ...MERGE_EVENT, merged: false });

      expect({ started: started(), recordedSkips }).toEqual({
        started: [],
        recordedSkips: [],
      });
      expect(logged).toEqual([
        expect.stringMatching(
          /owner\/name#5.*not ticketed.*(not[_ ]merged|without a merge)/i,
        ),
      ]);
    },
  );

  it.extend({ spec: "specs/spec-tickets/spec.md#FR42" })(
    "reports upkeep_branch for a merge from lore/spec-upkeep/2026-11-17",
    async () => {
      const recordedSkips: unknown[] = [];
      const { logged, started, run } = captureSkip({}, async (skip) => {
        recordedSkips.push(skip);
      });

      await run({
        ...MERGE_EVENT,
        branch: "lore/spec-upkeep/2026-11-17",
      });

      expect({ started: started(), recordedSkips }).toEqual({
        started: [],
        recordedSkips: [
          expect.objectContaining({
            repo: "owner/name",
            prNumber: 5,
            reason: "upkeep_branch",
          }),
        ],
      });
      expect(logged).toEqual([
        expect.stringMatching(/owner\/name#5.*not ticketed.*upkeep/i),
      ]);
    },
  );

  it.extend({ spec: "specs/spec-tickets/spec.md#FR43" })(
    "reports loop_off when the spec tickets loop is switched off for owner/name",
    async () => {
      const recordedSkips: unknown[] = [];
      const { logged, started, run } = captureSkip(
        { loopOn: async () => false },
        async (skip) => {
          recordedSkips.push(skip);
        },
      );

      await run(MERGE_EVENT);

      expect({ started: started(), recordedSkips }).toEqual({
        started: [],
        recordedSkips: [
          expect.objectContaining({
            repo: "owner/name",
            prNumber: 5,
            reason: "loop_off",
          }),
        ],
      });
      expect(logged).toEqual([
        expect.stringMatching(
          /owner\/name#5.*not ticketed.*(loop[_ ]off|switched off)/i,
        ),
      ]);
    },
  );

  it.extend({ spec: "specs/spec-tickets/spec.md#FR44" })(
    "reports not_default_branch for a merge into develop when the default branch is main",
    async () => {
      const recordedSkips: unknown[] = [];
      const { logged, started, run } = captureSkip(
        { defaultBranch: async () => "main" },
        async (skip) => {
          recordedSkips.push(skip);
        },
      );

      await run({ ...MERGE_EVENT, base_ref: "develop" });

      expect(started()).toEqual([]);
      expect(logged).toEqual([
        expect.stringMatching(/owner\/name#5.*not ticketed.*develop.*main/i),
      ]);
      expect(recordedSkips).toEqual([
        expect.objectContaining({
          repo: "owner/name",
          prNumber: 5,
          reason: "not_default_branch",
        }),
      ]);
    },
  );

  it.extend({ spec: "specs/spec-tickets/spec.md#FR45" })(
    "reports no_spec_changed when owner/name#5 changed only README.md",
    async () => {
      const recordedSkips: unknown[] = [];
      const { logged, started, run } = captureSkip(
        { changedFiles: async () => [{ path: "README.md", patch: null }] },
        async (skip) => {
          recordedSkips.push(skip);
        },
      );

      await run(MERGE_EVENT);

      expect({ started: started(), recordedSkips }).toEqual({
        started: [],
        recordedSkips: [
          expect.objectContaining({
            repo: "owner/name",
            prNumber: 5,
            reason: "no_spec_changed",
          }),
        ],
      });
      expect(logged).toEqual([
        expect.stringMatching(
          /owner\/name#5.*not ticketed.*(no[_ ]spec|no spec)/i,
        ),
      ]);
    },
  );
});

function captureSkip(
  overrides: Partial<SpecTicketsDeps> = {},
  recordSkip?: (skip: unknown) => Promise<void>,
) {
  const recorded = recordedPlanFloor();
  const logged: string[] = [];

  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });

  const deps = {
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
    ...(recordSkip ? { recordSkip } : {}),
  };
  const handlers = floorSpecTicketsHandlers(deps);

  return {
    logged,
    started: () =>
      recorded.requests.filter(({ path }) => path.endsWith("/start")),
    run: async (event: Record<string, unknown>) => {
      await handlers.get("github.pull_request.closed")?.(event);
    },
  };
}
