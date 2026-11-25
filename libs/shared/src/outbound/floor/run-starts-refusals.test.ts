import { describe, expect, it } from "vitest";
import { gitItem, valueItem } from "./floor-items.js";
import { recordedFloor } from "./recorded-floor.js";
import { withRunStarts, type RunStartRow } from "./run-starts.js";

describe("withRunStarts refusals", () => {
  it("refuses a start whose repository has no GitHub id recorded before the floor is called, and records nothing", async () => {
    const recorded = recordedFloor(() => ({
      run: { id: "run-1" },
      joined: false,
    }));
    const rows: RunStartRow[] = [];
    const client = withRunStarts(recorded.floor, {
      githubRepoIdOf: async (repo) => {
        throw new Error(`no GitHub id recorded for repository ${repo}`);
      },
      record: async (row) => {
        rows.push(row);
      },
    });

    const [outcome] = await Promise.allSettled([
      client.lines.start("code-review", {
        repo: "github.com/acme/app",
        startItems: {
          repo: gitItem("acme/app", "main"),
          started_by: valueItem("person:123"),
        },
      }),
    ]);

    expect({
      status: outcome.status,
      requests: recorded.requests.length,
      rows,
    }).toEqual({ status: "rejected", requests: 0, rows: [] });
  });
});
