import { describe, it, expect } from "vitest";
import {
  mirrorDocument,
  unmirrorDocument,
  type PushedItemLedger,
} from "./mirror-document.js";
import { parseEdgePhases } from "../../../domain/utopia/edges/edge-phases.js";
import type { EdgeSetRequest } from "../../../domain/utopia/edges/edge-sets.js";
import type { PushItem } from "../../../domain/utopia/statements.js";

const SPEC = [
  "## Runs",
  "",
  "- FR1 — Counts rounds. ([validated by counts rounds](../../src/a.test.ts#L7))",
  "",
].join("\n");

const input = {
  repo: "re-cinq/lore",
  path: "specs/runs/spec.md",
  content: SPEC,
  commit: "0123456789abcdef0123456789abcdef01234567",
  kind: "spec" as const,
};

function targets(setting: string, held: Record<string, string[]> = {}) {
  const steps: string[] = [];
  const rows = new Map(Object.entries(held));
  const record = async (path: string, ids: string[]) => {
    rows.set(path, ids);
  };

  return {
    steps,
    rows,
    targets: {
      text: { push: async () => ({ action: "created" as const }) },
      statements: {
        push: async (pushed: PushItem) => {
          steps.push(`item ${pushed.externalId}`);

          return { action: "created" as const };
        },
      },
      ledger: {
        pushedFor: async (path: string) => rows.get(path) ?? [],
        record,
      },
      sweepMissing: async () => {},
      edges: {
        phases: parseEdgePhases(setting),
        putEdgeSet: async (request: EdgeSetRequest) => {
          steps.push(`put ${request.set} ${request.edges.length}`);

          return { result: "created" as const };
        },
        deleteEdgeSet: async (set: string) => {
          steps.push(`delete ${set}`);

          return { result: "updated" as const };
        },
      },
    },
  };
}

describe("a document's links written as edges", () => {
  it("writes the document's set after its statement items and records its key", async () => {
    const mirrored = targets("validated_by:edges");

    await mirrorDocument(mirrored.targets, input);

    expect({
      steps: mirrored.steps,
      sets: mirrored.rows.get("/edge-sets:doc:specs/runs/spec.md"),
    }).toEqual({
      steps: [
        expect.stringMatching(/^item stmt:/),
        "put doc:specs/runs/spec.md 1",
      ],
      sets: ["doc:specs/runs/spec.md"],
    });
  });

  it("pushes a document a backfill would keep as pushed once more after its relation moved, and keeps it as pushed on the backfill after that", async () => {
    const mirrored = targets("validated_by:edges", {
      "specs/runs/spec.md": ["stmt:specs/runs/spec.md#s:fr1"],
    });
    const backfill = async () => {
      mirrored.steps.length = 0;
      await mirrorDocument(mirrored.targets, input, {
        skipMirroredStatements: true,
      });

      return mirrored.steps.map((step) => step.split(" ")[0]);
    };

    expect([await backfill(), await backfill()]).toEqual([["item", "put"], []]);
  });

  it("pushes a document once more on a backfill when its last edge write left a set open, though it was written under the phases in force", async () => {
    const mirrored = targets("validated_by:edges", {
      "specs/runs/spec.md": ["stmt:specs/runs/spec.md#s:fr1"],
      "/edge-phases:doc:specs/runs/spec.md": ["validated_by:edges"],
      "/edge-sets-open:doc:specs/runs/spec.md": ["doc:specs/runs/spec.md"],
    });

    await mirrorDocument(mirrored.targets, input, {
      skipMirroredStatements: true,
    });

    expect({
      steps: mirrored.steps.map((step) => step.split(" ")[0]),
      open: mirrored.rows.get("/edge-sets-open:doc:specs/runs/spec.md"),
    }).toEqual({ steps: ["item", "put"], open: [] });
  });

  it("keeps a document a backfill finds as pushed, with no relation moved, and records nothing more for it", async () => {
    const mirrored = targets("", {
      "specs/runs/spec.md": ["stmt:specs/runs/spec.md#s:fr1"],
    });

    await mirrorDocument(mirrored.targets, input, {
      skipMirroredStatements: true,
    });

    expect({ steps: mirrored.steps, rows: [...mirrored.rows.keys()] }).toEqual({
      steps: [],
      rows: ["specs/runs/spec.md"],
    });
  });

  it("writes and deletes a document's set under the document's write lock, passing the lock's check to each request and recording its keys through the lock's ledger", async () => {
    const mirrored = targets("validated_by:edges", {
      "/edge-sets:doc:specs/runs/spec.md": ["doc:specs/runs/spec.md#old"],
    });
    const seen: string[] = [];
    const lockRows = new Map<string, string[]>([
      ["/edge-sets:doc:specs/runs/spec.md", ["doc:specs/runs/spec.md#old"]],
    ]);
    const lockLedger = {
      pushedFor: async (key: string) => lockRows.get(key) ?? [],
      record: async (key: string, ids: string[]) => {
        lockRows.set(key, ids);
      },
    };
    const locked = {
      ...mirrored.targets,
      withDocEdgeWrite: async <Result>(
        path: string,
        write: (
          beforePush: () => Promise<void>,
          ledger: typeof lockLedger,
        ) => Promise<Result>,
      ) => {
        seen.push(`lock ${path}`);
        const result = await write(async () => {
          seen.push("check");
        }, lockLedger);

        seen.push(`unlock ${path}`);

        return result;
      },
      edges: {
        ...mirrored.targets.edges,
        putEdgeSet: async (
          request: EdgeSetRequest,
          before?: () => Promise<void>,
        ) => {
          await before?.();
          seen.push(`put ${request.set}`);

          return { result: "created" as const };
        },
        deleteEdgeSet: async (set: string, before?: () => Promise<void>) => {
          await before?.();
          seen.push(`delete ${set}`);

          return { result: "updated" as const };
        },
      },
    };

    await mirrorDocument(locked, input);

    expect({
      landedOnTheLock: lockRows.get("/edge-sets:doc:specs/runs/spec.md"),
      landedElsewhere: mirrored.rows.get("/edge-sets:doc:specs/runs/spec.md"),
    }).toEqual({
      landedOnTheLock: ["doc:specs/runs/spec.md"],
      landedElsewhere: ["doc:specs/runs/spec.md#old"],
    });
    expect(seen).toEqual([
      "lock specs/runs/spec.md",
      "check",
      "put doc:specs/runs/spec.md",
      "check",
      "delete doc:specs/runs/spec.md#old",
      "unlock specs/runs/spec.md",
    ]);
  });

  it("deletes a deleted document's set with its statement items", async () => {
    const mirrored = targets("validated_by:edges", {
      "/edge-sets:doc:specs/runs/spec.md": ["doc:specs/runs/spec.md"],
    });

    await unmirrorDocument(mirrored.targets, input.path);

    expect(mirrored.steps).toEqual(["delete doc:specs/runs/spec.md"]);
  });
});

describe("a document's set under a lock that reads the repository's states", () => {
  const writtenUnder = async (began: string, now: string) => {
    const mirrored = targets(began);
    const lockLedger = {
      ...mirrored.targets.ledger,
      edgePhases: async () => parseEdgePhases(now),
    };

    await mirrorDocument(
      {
        ...mirrored.targets,
        withDocEdgeWrite: (_path, write) => write(async () => {}, lockLedger),
      },
      input,
    );

    return mirrored.steps.filter((step) => !step.startsWith("item"));
  };

  it("records the phases its lock read through the ledger the lock holds, after the set it wrote and before it lets the lock go", async () => {
    const mirrored = targets("");
    const recordThrough =
      (by: string) => async (key: string, ids: string[]) => {
        mirrored.steps.push(`${by} records ${key}`);
        mirrored.rows.set(key, ids);
      };

    await mirrorDocument(
      {
        ...mirrored.targets,
        ledger: { ...mirrored.targets.ledger, record: recordThrough("push") },
        withDocEdgeWrite: async (_path, write) => {
          mirrored.steps.push("lock");
          const written = await write(async () => {}, {
            ...mirrored.targets.ledger,
            record: recordThrough("lock"),
            edgePhases: async () => parseEdgePhases("validated_by:edges"),
          });

          mirrored.steps.push("unlock");

          return written;
        },
      },
      input,
    );

    expect(
      mirrored.steps.filter((step) => !/^(item|push records [^/])/.test(step)),
    ).toEqual([
      "lock",
      "lock records /edge-sets-open:doc:specs/runs/spec.md",
      "put doc:specs/runs/spec.md 1",
      "lock records /edge-sets:doc:specs/runs/spec.md",
      "lock records /edge-sets-open:doc:specs/runs/spec.md",
      "lock records /edge-phases:doc:specs/runs/spec.md",
      "unlock",
    ]);
  });

  it("writes the document's set from the phases its lock reads, not those the push began with", async () => {
    expect({
      drainingThenWriting: await writtenUnder(
        "validated_by:drain",
        "validated_by:edges",
      ),
      writingThenStatements: await writtenUnder("validated_by:edges", ""),
    }).toEqual({
      drainingThenWriting: ["put doc:specs/runs/spec.md 1"],
      writingThenStatements: [],
    });
  });

  const backfillAfter = async (began: string, now: string, at: string) => {
    const mirrored = targets(began);
    const underLock = (phases: string) => ({
      withDocEdgeWrite: <Result>(
        _path: string,
        write: (
          beforePush: () => Promise<void>,
          ledger: PushedItemLedger,
        ) => Promise<Result>,
      ) =>
        write(async () => {}, {
          ...mirrored.targets.ledger,
          edgePhases: async () => parseEdgePhases(phases),
        }),
    });

    await mirrorDocument({ ...mirrored.targets, ...underLock(now) }, input);
    const recorded = mirrored.rows.get("/edge-phases:doc:specs/runs/spec.md");

    mirrored.steps.length = 0;
    await mirrorDocument(
      {
        ...mirrored.targets,
        edges: { ...mirrored.targets.edges, phases: parseEdgePhases(at) },
        ...underLock(at),
      },
      input,
      { skipMirroredStatements: true },
    );

    return {
      recorded,
      backfill: mirrored.steps.map((step) => step.split(" ")[0]),
    };
  };

  it("records the phases its lock read for a document whose push began at edges and whose set was deleted at drain, so a backfill at edges writes it again", async () => {
    expect(
      await backfillAfter(
        "validated_by:edges",
        "validated_by:drain",
        "validated_by:edges",
      ),
    ).toEqual({
      recorded: ["validated_by:drain"],
      backfill: ["item", "put"],
    });
  });

  it("records phases no backfill finds in force for a document whose items carried its relation and whose set its lock wrote, so a backfill at the phases its lock read writes it again", async () => {
    expect(
      await backfillAfter("", "validated_by:edges", "validated_by:edges"),
    ).toEqual({
      recorded: ["validated_by:edges (items: none)"],
      backfill: ["item", "put"],
    });
  });
});

describe("a deleted document's sets once no document relation is moved", () => {
  const deletedUnder = async (held: Record<string, string[]>) => {
    const mirrored = targets("validated_by:edges", held);
    const lockLedger = {
      ...mirrored.targets.ledger,
      edgePhases: async () => parseEdgePhases(""),
    };

    await unmirrorDocument(
      {
        ...mirrored.targets,
        withDocEdgeWrite: (_path, write) => write(async () => {}, lockLedger),
      },
      input.path,
    );

    return mirrored.steps;
  };

  it("deletes a deleted document's landed and open sets though its relations went back to statements before its lock read, and sends nothing for one that holds none", async () => {
    expect({
      held: await deletedUnder({
        "/edge-sets:doc:specs/runs/spec.md": ["doc:specs/runs/spec.md#1/2"],
        "/edge-sets-open:doc:specs/runs/spec.md": [
          "doc:specs/runs/spec.md#2/2",
        ],
      }),
      none: await deletedUnder({}),
    }).toEqual({
      held: [
        "delete doc:specs/runs/spec.md#1/2",
        "delete doc:specs/runs/spec.md#2/2",
      ],
      none: [],
    });
  });
});
