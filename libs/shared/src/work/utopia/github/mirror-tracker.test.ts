import { describe, it, expect } from "vitest";
import type { TrackedEntry } from "../../../domain/github-entries.js";
import type { PushItem } from "../../../domain/utopia/statements.js";
import type { IngestDocument } from "../../../domain/utopia/memory/memory-documents.js";
import { mirrorTrackedEntry } from "./mirror-tracker.js";
import { enforceTrue } from "../../../lib/enforce.js";

const PULL: TrackedEntry = {
  kind: "pull",
  number: 3806,
  title: "Allow config-only context templates",
  body: "Closes #3733",
  author: "lore-agent[bot]",
  labels: [],
  openedAt: "2026-12-01T12:39:00Z",
  closedAt: null,
  mergedAt: null,
  updatedAt: "2026-12-11T19:12:36Z",
};

function mirror() {
  const rows = new Map<string, string[]>();
  const dates: string[][] = [];
  const deps = {
    text: {
      push: async (document: IngestDocument) => {
        dates.push(["text", document.doc_time ?? ""]);

        return { action: "created" as const };
      },
    },
    statements: {
      push: async (pushed: PushItem) => {
        dates.push([
          "item",
          "doc_time" in pushed ? (pushed.doc_time ?? "") : "",
        ]);

        return { action: "created" as const };
      },
    },
    dates: {
      pushedFor: async (key: string) => rows.get(key) ?? [],
      record: async (key: string, ids: string[]) => {
        rows.set(key, ids);
      },
    },
  };

  return {
    rows,
    push: async (entry: TrackedEntry) => {
      dates.length = 0;
      await mirrorTrackedEntry(deps, "re-cinq/lore", entry);

      return [...new Set(dates.map(([, time]) => time))];
    },
    pushEach: async (entry: TrackedEntry) => {
      dates.length = 0;
      await mirrorTrackedEntry(deps, "re-cinq/lore", entry);

      return Object.fromEntries(dates);
    },
  };
}

describe("the date a pull request or issue is mirrored with", () => {
  it("keeps the date of its last push while only GitHub's update time moved, and takes the new update time once its title, description or state changed", async () => {
    const tracker = mirror();

    expect([
      await tracker.push(PULL),
      await tracker.push({ ...PULL, updatedAt: "2026-12-11T20:29:35Z" }),
      await tracker.push({
        ...PULL,
        body: "Closes #3733\nRefs #3900",
        updatedAt: "2026-12-12T08:00:00Z",
      }),
    ]).toEqual([
      ["2026-12-11T19:12:36Z"],
      ["2026-12-11T19:12:36Z"],
      ["2026-12-12T08:00:00Z"],
    ]);
  });

  it("keeps the statements' date when only a label changed the text", async () => {
    const tracker = mirror();

    await tracker.push(PULL);
    const labelled = await tracker.pushEach({
      ...PULL,
      labels: ["utopia"],
      updatedAt: "2026-12-11T20:29:35Z",
    });

    expect(labelled).toEqual({
      text: "2026-12-11T20:29:35Z",
      item: "2026-12-11T19:12:36Z",
    });
  });

  it("records the date of the text that landed and none for statements Utopia refused", async () => {
    const rows = new Map<string, string[]>();

    await mirrorTrackedEntry(
      {
        text: { push: async () => ({ action: "created" as const }) },
        statements: {
          push: async () => Promise.reject(new Error("utopia answered 503")),
        },
        dates: {
          pushedFor: async (key: string) => rows.get(key) ?? [],
          record: async (key: string, ids: string[]) => {
            rows.set(key, ids);
          },
        },
      },
      "re-cinq/lore",
      PULL,
    );

    expect([...rows.keys()]).toEqual(["/tracker-date:text:pull:3806"]);
  });

  it("fails only after both pushes ended when the ledger fails for one of them", async () => {
    const steps: string[] = [];
    let landStatements: () => void = () => undefined;
    const statementsWait = new Promise<void>((resolve) => {
      landStatements = resolve;
    });
    const mirrored = mirrorTrackedEntry(
      {
        text: { push: async () => ({ action: "created" as const }) },
        statements: {
          push: async () => {
            await statementsWait;
            steps.push("statements landed");

            return { action: "created" as const };
          },
        },
        dates: {
          pushedFor: async (key: string) => {
            enforceTrue(!key.includes(":text:"), Error, "ledger unreachable");

            return [];
          },
          record: async () => undefined,
        },
      },
      "re-cinq/lore",
      PULL,
    ).catch((failure: Error) => {
      steps.push(`failed: ${failure.message}`);
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    landStatements();
    await mirrored;

    expect(steps).toEqual(["statements landed", "failed: ledger unreachable"]);
  });

  it("dates it by GitHub's update time without a ledger, as before", async () => {
    const dated: string[] = [];

    await mirrorTrackedEntry(
      {
        text: {
          push: async (document: IngestDocument) => {
            dated.push(document.doc_time ?? "");

            return { action: "created" as const };
          },
        },
        statements: { push: async () => ({ action: "created" as const }) },
      },
      "re-cinq/lore",
      { ...PULL, updatedAt: "2026-12-11T20:29:35Z" },
    );

    expect(dated).toEqual(["2026-12-11T20:29:35Z"]);
  });
});
