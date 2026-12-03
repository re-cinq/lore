import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@re-cinq/lore-shared/floor/floor-client.js", async (original) => ({
  ...(await original<object>()),
  floorConfigured: vi.fn(),
}));
vi.mock("../../../work/floor/floor-backed-runs.js", () => ({
  floorRunReader: vi.fn(),
}));

import { floorConfigured } from "@re-cinq/lore-shared/floor/floor-client.js";
import { floorRunReader } from "../../../work/floor/floor-backed-runs.js";
import { openTriageRuns } from "./triage.js";

const STAGES = [{ node_id: "diagnose", state: "running" }];

function floorPaging(page: (query: object) => Promise<object>) {
  vi.mocked(floorConfigured).mockReturnValue(true);
  vi.mocked(floorRunReader).mockReturnValue({ page } as never);
}

describe("openTriageRuns", () => {
  afterEach(() => vi.clearAllMocks());

  it("answers re-cinq/lore's running run on issue 42 with its stages, leaving out the finished run on issue 41", async () => {
    const asked: object[] = [];

    floorPaging(async (query) => {
      asked.push(query);

      return {
        runs: [
          {
            run: { id: "r2", status: "running", args: { issue_number: 42 } },
            pipeline: STAGES,
          },
          {
            run: { id: "r1", status: "finished", args: { issue_number: 41 } },
            pipeline: [],
          },
        ],
      };
    });

    expect({ runs: await openTriageRuns("re-cinq/lore"), asked }).toEqual({
      runs: [{ id: "r2", issueNumber: "42", pipeline: STAGES }],
      asked: [{ repo: "re-cinq/lore", line: "issue-triage", limit: 50 }],
    });
  });

  it("answers no runs on a deployment given no floor, asking no floor reader", async () => {
    vi.mocked(floorConfigured).mockReturnValue(false);

    expect({
      runs: await openTriageRuns("re-cinq/lore"),
      readers: vi.mocked(floorRunReader).mock.calls,
    }).toEqual({ runs: [], readers: [] });
  });

  it("answers no runs when the floor refuses the page, rather than failing the triage list", async () => {
    floorPaging(() => Promise.reject(new Error("floor unavailable")));

    expect(await openTriageRuns("re-cinq/lore")).toEqual([]);
  });
});
