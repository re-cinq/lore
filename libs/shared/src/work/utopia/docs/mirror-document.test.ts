import { describe, it, expect } from "vitest";
import { enforceTrue } from "../../../lib/enforce.js";
import {
  mirrorDocument,
  unmirrorDocument,
  vanishedDocuments,
  type DocListing,
  type DocMirrorDeps,
} from "./mirror-document.js";
import type { IngestDocument } from "../../../domain/utopia/memory/memory-documents.js";
import type { PushItem } from "../../../domain/utopia/statements.js";
import type { DocumentMirrorDeps } from "../push-items.js";
import type {
  DocumentPushOutcome,
  PushAction,
} from "../../../outbound/utopia/utopia-client.js";

const SPEC = [
  "## Chain",
  "",
  "- FR1 — Pushed. ([validated by pushes](src/a.test.ts#L3))",
  "- FR2 — Counted.",
  "",
].join("\n");

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

const textRecorder = (answer: DocumentPushOutcome["action"] = "created") => {
  const pushed: IngestDocument[] = [];

  return {
    pushed,
    deps: {
      push: async (document: IngestDocument) => {
        pushed.push(document);

        return { action: answer };
      },
    },
  };
};

const statementRecorder = (answer: (pushed: PushItem) => PushAction) => {
  const pushed: PushItem[] = [];

  return {
    pushed,
    deps: {
      push: async (candidate: PushItem) => {
        pushed.push(candidate);

        return { action: answer(candidate) };
      },
    },
  };
};

const targetsOf = (
  text: DocumentMirrorDeps,
  statements: DocMirrorDeps,
  previous: Record<string, string[]> = {},
) => {
  const recorded: Record<string, string[]> = {};
  const listed: Record<string, DocListing | null> = {};
  const swept: number[] = [];

  return {
    recorded,
    listed,
    swept,
    targets: {
      text,
      statements,
      ledger: {
        pushedFor: async (path: string) => previous[path] ?? [],
        record: async (path: string, externalIds: string[]) => {
          recorded[path] = externalIds;
        },
      },
      listing: {
        list: async (path: string, listing: DocListing | null) => {
          listed[path] = listing;
        },
      },
      sweepMissing: async () => {
        swept.push(swept.length + 1);
      },
    },
  };
};

const input = {
  repo: "re-cinq/lore",
  path: "specs/mirror/spec.md",
  content: SPEC,
  commit: COMMIT,
  kind: "spec" as const,
};

describe("mirrorDocument", () => {
  it("pushes doc:specs/mirror/spec.md whole to the text source and one stmt item per statement to the statements source, counting created, updated and unchanged", async () => {
    const answers: Record<string, PushAction> = {
      "stmt:specs/mirror/spec.md#s:fr1": "updated",
      "stmt:specs/mirror/spec.md#s:fr2": "unchanged",
    };
    const text = textRecorder("created");
    const statements = statementRecorder(
      (candidate) => answers[candidate.externalId],
    );
    const outcome = await mirrorDocument(
      targetsOf(text.deps, statements.deps).targets,
      input,
    );

    expect({
      outcome,
      text: text.pushed.map((document) => document.external_id),
      statements: statements.pushed.map((candidate) => candidate.externalId),
    }).toEqual({
      outcome: { items: 3, created: 1, updated: 1, unchanged: 1, failed: [] },
      text: ["doc:specs/mirror/spec.md"],
      statements: [
        "stmt:specs/mirror/spec.md#s:fr1",
        "stmt:specs/mirror/spec.md#s:fr2",
      ],
    });
  });

  it("pushes only doc:specs/mirror/spec.md when statements already mirrored are skipped and the ledger holds stmt:specs/mirror/spec.md#s:fr1", async () => {
    const text = textRecorder("unchanged");
    const statements = statementRecorder(() => "created");
    const mirrored = targetsOf(text.deps, statements.deps, {
      "specs/mirror/spec.md": ["stmt:specs/mirror/spec.md#s:fr1"],
    });
    const outcome = await mirrorDocument(mirrored.targets, input, {
      skipMirroredStatements: true,
    });

    expect({
      outcome,
      text: text.pushed.map((document) => document.external_id),
      statements: statements.pushed.length,
      recorded: mirrored.recorded,
    }).toEqual({
      outcome: { items: 1, created: 0, updated: 0, unchanged: 1, failed: [] },
      text: ["doc:specs/mirror/spec.md"],
      statements: 0,
      recorded: {},
    });
  });

  it("pushes the stmt items of specs/mirror/spec.md when statements already mirrored are skipped and the ledger holds none", async () => {
    const statements = statementRecorder(() => "created");

    await mirrorDocument(
      targetsOf(textRecorder().deps, statements.deps).targets,
      input,
      { skipMirroredStatements: true },
    );

    expect(statements.pushed.map((candidate) => candidate.externalId)).toEqual([
      "stmt:specs/mirror/spec.md#s:fr1",
      "stmt:specs/mirror/spec.md#s:fr2",
    ]);
  });

  it("pushes the statement-keyed items of a backfilled document whose ledger holds the positional #0000 and #0000.2 once, tombstoning both and sweeping", async () => {
    const statements = statementRecorder(() => "created");
    const mirrored = targetsOf(textRecorder().deps, statements.deps, {
      "specs/mirror/spec.md": [
        "stmt:specs/mirror/spec.md#0000",
        "stmt:specs/mirror/spec.md#0000.2",
      ],
    });

    await mirrorDocument(mirrored.targets, input, {
      skipMirroredStatements: true,
    });

    expect({
      pushed: statements.pushed.map((candidate) => candidate.externalId),
      swept: mirrored.swept,
      recorded: mirrored.recorded,
    }).toEqual({
      pushed: [
        "stmt:specs/mirror/spec.md#s:fr1",
        "stmt:specs/mirror/spec.md#s:fr2",
        "stmt:specs/mirror/spec.md#0000",
        "stmt:specs/mirror/spec.md#0000.2",
      ],
      swept: [1],
      recorded: {
        "specs/mirror/spec.md": [
          "stmt:specs/mirror/spec.md#s:fr1",
          "stmt:specs/mirror/spec.md#s:fr2",
        ],
      },
    });
  });

  it("names a statement item whose push threw under failed, still pushes the others and the text", async () => {
    const text = textRecorder();
    const statements = statementRecorder(() => "created");
    const failing = {
      push: async (candidate: PushItem) => {
        enforceTrue(
          !candidate.externalId.endsWith("#s:fr1"),
          Error,
          "utopia answered 422: bad entity",
        );

        return statements.deps.push(candidate);
      },
    };
    const outcome = await mirrorDocument(
      targetsOf(text.deps, failing).targets,
      input,
    );

    expect({ outcome, pushed: statements.pushed.length }).toEqual({
      outcome: {
        items: 3,
        created: 2,
        updated: 0,
        unchanged: 0,
        failed: [
          "stmt:specs/mirror/spec.md#s:fr1: utopia answered 422: bad entity",
        ],
      },
      pushed: 1,
    });
  });

  it("names doc:specs/mirror/spec.md under failed when Utopia answers duplicate for the text", async () => {
    const outcome = await mirrorDocument(
      targetsOf(
        textRecorder("duplicate").deps,
        statementRecorder(() => "created").deps,
      ).targets,
      input,
    );

    expect(outcome.failed).toEqual([
      "doc:specs/mirror/spec.md: duplicate, another document in the knowledge base holds the same content",
    ]);
  });
});

describe("mirrorDocument test titles", () => {
  it("reads src/a.test.ts and src/gone.test.ts at the commit and names the a.test.ts:3 link by its it title, linking nothing for the file that is gone", async () => {
    const statements = statementRecorder(() => "created");
    const reads: string[] = [];
    const readTest = async (path: string, commit: string) => {
      reads.push(`${path}@${commit}`);

      return path === "src/a.test.ts"
        ? 'describe("mirror", () => {\n  it("pushes the doc item", () => {});\n});'
        : null;
    };

    await mirrorDocument(
      targetsOf(textRecorder().deps, { ...statements.deps, readTest }).targets,
      {
        ...input,
        content:
          "## Chain\n\n- FR1 — Pushed. ([validated by `a.test.ts:3`](src/a.test.ts#L2), [`gone.test.ts:1`](src/gone.test.ts#L1))\n",
      },
    );

    expect({ reads, statement: statements.pushed[0] }).toMatchObject({
      reads: [`src/a.test.ts@${COMMIT}`, `src/gone.test.ts@${COMMIT}`],
      statement: {
        e: [
          ["re-cinq/lore:specs/mirror/spec.md#chain", "Section", true],
          ["re-cinq/lore:specs/mirror/spec.md#s:fr1", "Statement", true],
          ["re-cinq/lore:src/a.test.ts::pushes the doc item", "Test", true],
        ],
      },
    });
  });
});

describe("mirrorDocument removed statements", () => {
  const PREVIOUS = {
    "specs/mirror/spec.md": [
      "stmt:specs/mirror/spec.md#s:fr1",
      "stmt:specs/mirror/spec.md#s:fr2",
      "stmt:specs/mirror/spec.md#s:fr3",
      "stmt:specs/mirror/spec.md#s:fr3.2",
    ],
  };

  it("tombstones #s:fr3 and #s:fr3.2, last pushed but gone from the spec, sweeps once and records #s:fr1 and #s:fr2", async () => {
    const statements = statementRecorder(() => "unchanged");
    const mirror = targetsOf(textRecorder().deps, statements.deps, PREVIOUS);

    await mirrorDocument(mirror.targets, input);

    expect({
      tombstoned: statements.pushed.filter((pushed) => "deleted" in pushed),
      swept: mirror.swept,
      recorded: mirror.recorded,
    }).toEqual({
      tombstoned: [
        { externalId: "stmt:specs/mirror/spec.md#s:fr3", deleted: true },
        { externalId: "stmt:specs/mirror/spec.md#s:fr3.2", deleted: true },
      ],
      swept: [1],
      recorded: {
        "specs/mirror/spec.md": [
          "stmt:specs/mirror/spec.md#s:fr1",
          "stmt:specs/mirror/spec.md#s:fr2",
        ],
      },
    });
  });

  it("records the pushed ids without sweeping when no statement was removed", async () => {
    const mirror = targetsOf(
      textRecorder().deps,
      statementRecorder(() => "created").deps,
    );

    await mirrorDocument(mirror.targets, input);

    expect({ swept: mirror.swept, recorded: mirror.recorded }).toEqual({
      swept: [],
      recorded: {
        "specs/mirror/spec.md": [
          "stmt:specs/mirror/spec.md#s:fr1",
          "stmt:specs/mirror/spec.md#s:fr2",
        ],
      },
    });
  });

  it("neither sweeps nor records when the #s:fr3 tombstone fails, so the next push sends it again", async () => {
    const failing = {
      push: async (candidate: PushItem) => {
        enforceTrue(
          !candidate.externalId.endsWith("#s:fr3"),
          Error,
          "utopia answered 503: busy",
        );

        return { action: "unchanged" as const };
      },
    };
    const mirror = targetsOf(textRecorder().deps, failing, PREVIOUS);

    await mirrorDocument(mirror.targets, input);

    expect({ swept: mirror.swept, recorded: mirror.recorded }).toEqual({
      swept: [],
      recorded: {},
    });
  });
});

describe("unmirrorDocument", () => {
  it("tombstones doc:adrs/ADR-1.md and its last pushed stmt:adrs/ADR-1.md#0000, sweeps and records nothing for the path", async () => {
    const text = textRecorder("marked_missing");
    const statements = statementRecorder(() => "marked_missing");
    const mirror = targetsOf(text.deps, statements.deps, {
      "adrs/ADR-1.md": ["stmt:adrs/ADR-1.md#0000"],
    });
    const outcome = await unmirrorDocument(mirror.targets, "adrs/ADR-1.md");

    expect({
      outcome,
      text: text.pushed,
      statements: statements.pushed,
      swept: mirror.swept,
      recorded: mirror.recorded,
    }).toEqual({
      outcome: { items: 2, created: 0, updated: 0, unchanged: 0, failed: [] },
      text: [
        {
          external_id: "doc:adrs/ADR-1.md",
          filename: "adrs/ADR-1.md",
          deleted: true,
        },
      ],
      statements: [{ externalId: "stmt:adrs/ADR-1.md#0000", deleted: true }],
      swept: [1],
      recorded: { "adrs/ADR-1.md": [] },
    });
  });
});

describe("unmirrorDocument with a failed sweep", () => {
  it("records a sweep as owed when the sweep after README.md's text tombstone fails, README.md holding no statement items that could list it again", async () => {
    const owed: string[] = [];
    const mirror = targetsOf(
      textRecorder("marked_missing").deps,
      statementRecorder(() => "marked_missing").deps,
    );
    const targets = {
      ...mirror.targets,
      sweepMissing: () => Promise.reject(new Error("Utopia answered 503")),
      owedSweep: { owe: async () => void owed.push("owed") },
    };

    await expect(unmirrorDocument(targets, "README.md")).rejects.toThrow(
      "Utopia answered 503",
    );
    expect({ owed, listed: mirror.listed }).toEqual({
      owed: ["owed"],
      listed: { "README.md": null },
    });
  });
});

describe("mirrorDocument listing", () => {
  const DRAFT = `| Field | Value |\n| ----- | ----- |\n| Status | Draft |\n\n${SPEC}`;

  it("lists specs/mirror/spec.md as a spec with its Draft pill once its text landed, on an ingest and on a backfill that skips its statements", async () => {
    const statements = statementRecorder(() => "created").deps;
    const ingest = targetsOf(textRecorder().deps, statements);
    const backfill = targetsOf(textRecorder("unchanged").deps, statements, {
      "specs/mirror/spec.md": ["stmt:specs/mirror/spec.md#0000"],
    });

    await mirrorDocument(ingest.targets, { ...input, content: DRAFT });
    await mirrorDocument(
      backfill.targets,
      { ...input, content: DRAFT },
      { skipMirroredStatements: true },
    );

    expect([ingest.listed, backfill.listed]).toEqual([
      {
        "specs/mirror/spec.md": {
          kind: "spec",
          status: { status: "draft", label: "Draft" },
        },
      },
      {
        "specs/mirror/spec.md": {
          kind: "spec",
          status: { status: "draft", label: "Draft" },
        },
      },
    ]);
  });

  it("lists nothing for specs/mirror/spec.md when Utopia answers duplicate for its text", async () => {
    const mirror = targetsOf(
      textRecorder("duplicate").deps,
      statementRecorder(() => "created").deps,
    );

    await mirrorDocument(mirror.targets, input);

    expect(mirror.listed).toEqual({});
  });

  it("lists a README.md doc with no status, and a deleted adrs/ADR-1.md as null", async () => {
    const mirror = targetsOf(
      textRecorder().deps,
      statementRecorder(() => "created").deps,
    );

    await mirrorDocument(mirror.targets, {
      ...input,
      path: "README.md",
      kind: "doc",
      content: DRAFT,
    });
    await unmirrorDocument(mirror.targets, "adrs/ADR-1.md");

    expect(mirror.listed).toEqual({
      "README.md": { kind: "doc", status: null },
      "adrs/ADR-1.md": null,
    });
  });

  it("lists a deleted adrs/ADR-1.md as null once its text tombstone landed, though its stmt tombstone failed and its ids stay recorded", async () => {
    const failing = {
      push: async () => Promise.reject(new Error("utopia answered 503: busy")),
    };
    const mirror = targetsOf(textRecorder("marked_missing").deps, failing, {
      "adrs/ADR-1.md": ["stmt:adrs/ADR-1.md#0000"],
    });

    await unmirrorDocument(mirror.targets, "adrs/ADR-1.md");

    expect({ listed: mirror.listed, recorded: mirror.recorded }).toEqual({
      listed: { "adrs/ADR-1.md": null },
      recorded: {},
    });
  });
});

describe("vanishedDocuments", () => {
  it("names adrs/ADR-1.md, which Lore records as mirrored and the tree no longer holds, and keeps README.md and specs/mirror/spec.md", () => {
    expect(
      vanishedDocuments(
        ["README.md", "adrs/ADR-1.md", "specs/mirror/spec.md"],
        ["README.md", "specs/mirror/spec.md", "src/index.ts"],
      ),
    ).toEqual({ outcome: "ok", candidates: ["adrs/ADR-1.md"] });
  });

  it("refuses a tree that leaves out 3 of 4 mirrored documents, and names none for an empty tree", () => {
    const mirrored = ["README.md", "adrs/ADR-1.md", "docs/a.md", "docs/b.md"];

    expect([
      vanishedDocuments(mirrored, ["README.md"]),
      vanishedDocuments(mirrored, []),
    ]).toEqual([
      {
        outcome: "refused-suspicious-tree",
        candidateCount: 3,
        inScopeDocCount: 4,
      },
      { outcome: "ok", candidates: [] },
    ]);
  });
});
