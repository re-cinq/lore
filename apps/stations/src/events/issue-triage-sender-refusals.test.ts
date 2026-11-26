import { describe, expect, it } from "vitest";
import { eventStart } from "@re-cinq/lore-shared/floor/floor-items.js";
import { recordedFloor } from "@re-cinq/lore-shared/floor/recorded-floor.js";
import {
  withRunStarts,
  type RunStartRow,
  type RunStartStore,
} from "@re-cinq/lore-shared/floor/run-starts.js";
import { triageStart } from "../work/issue-triage-tick/issue-triage-tick.js";

const REPO = "acme/widgets";
const ISSUE = { number: 7, url: "https://github.com/acme/widgets/issues/7" };

describe("An issue-triage start from an event whose sender is not a GitHub numeric id is refused (FR-213, FR-215)", () => {
  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-215" })(
    "refuses an event-started triage start whose sender id is not a whole number before the floor is called, and records no starter",
    async () => {
      const recorded = recordedFloor(() => undefined);
      const rows: RunStartRow[] = [];
      const store: RunStartStore = {
        githubRepoIdOf: async () => 2002,
        record: async (row) => {
          rows.push(row);
        },
      };
      const floor = withRunStarts(recorded.floor, store);
      const outcomes: string[] = [];

      for (const sender of ["456abc", 4.5, -3, "1:2"]) {
        const start = triageStart(
          REPO,
          ISSUE,
          "main",
          eventStart(sender as unknown as number),
        );

        outcomes.push(
          await floor.lines.start("issue-triage", start).then(
            () => "started",
            () => "refused",
          ),
        );
      }

      expect({ outcomes, floorRequests: recorded.requests, rows }).toEqual({
        outcomes: ["refused", "refused", "refused", "refused"],
        floorRequests: [],
        rows: [],
      });
    },
  );
});
