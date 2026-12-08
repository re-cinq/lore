import { describe, expect, it } from "vitest";
import { enforceTrue } from "../../lib/enforce.js";
import { extname } from "node:path";
import {
  isTombstone,
  wireBody,
  type PushItem,
} from "../../domain/utopia/statements.js";
import {
  memoryDocument,
  episodeDocument,
  type IngestDocument,
} from "../../domain/utopia/memory/memory-documents.js";
import type {
  KnowledgeKind,
  KnowledgeScope,
} from "../../outbound/project/knowledge/knowledge-port.js";
import type { KnowledgeEntry } from "../../outbound/project/knowledge/knowledge-write.js";
import { knowledgeWriterCases } from "../../outbound/project/knowledge/test-helpers/knowledge-writer-cases.js";
import {
  EVERY_REPO_ENTRY,
  REPO,
} from "../../outbound/project/knowledge/test-helpers/knowledge-writer-fixtures.js";
import { extractCodeSymbols } from "../spec-trace/reference-extractor.js";
import { mirrorDocument, unmirrorDocument } from "./docs/mirror-document.js";
import { mirrorCommit } from "./git-history/mirror-commits.js";
import { mirrorTagsAndReleases } from "./github/mirror-releases.js";
import { mirrorTrackedEntry } from "./github/mirror-tracker.js";
import {
  utopiaKnowledgeWriter,
  type UtopiaTextSource,
  type UtopiaWriteTargets,
} from "./knowledge-writer.js";
import { pushDocuments } from "./push-items.js";
import {
  mirrorCodeFiles,
  tombstoneCodeFiles,
} from "./test-coverage/mirror-code.js";
import {
  mirrorTestReport,
  tombstoneTestFiles,
} from "./test-coverage/mirror-test-report.js";

const repo = "re-cinq/lore";

class FakeUtopia {
  readonly sent = new Map<string, string[]>();
  readonly swept: string[] = [];
  private readonly held = new Map<string, string>();
  private readonly refused = new Set<string>();
  private readonly ledger = new Map<string, string[]>();
  private readonly unreadable = new Set<string>();
  readonly owed: string[] = [];
  sweepFails = false;

  refuse(key: string): void {
    this.refused.add(key);
  }

  breakLedger(key: string): void {
    this.unreadable.add(key);
  }

  targets(prefix = ""): UtopiaWriteTargets {
    return {
      text: (source: UtopiaTextSource) => this.documents(`${prefix}${source}`),
      statements: {
        push: async (pushed: PushItem) =>
          this.pushStatement(`${prefix}test-coverage`, pushed),
      },
      memory: (kind) => this.documents(`${prefix}${kind}`),
      ledger: {
        pushedFor: async (key) => this.ledgerOf(key),
        record: async (key, ids) => {
          this.ledger.set(key, ids);
        },
      },
      sweep: async (kind) => {
        enforceTrue(
          !this.sweepFails,
          Error,
          "utopia answered 503 to the sweep",
        );
        this.swept.push(kind);
      },
      owedSweep: {
        owe: async () => {
          this.owed.push("coverage");
        },
      },
    };
  }

  private ledgerOf(key: string): string[] {
    enforceTrue(
      !this.unreadable.has(key),
      Error,
      `ledger of ${key} unreadable`,
    );

    return this.ledger.get(key) ?? [];
  }
  bodies(): Record<string, string[]> {
    return Object.fromEntries(
      [...this.sent].map(([source, bodies]) => [source, [...bodies].sort()]),
    );
  }

  private documents(source: string) {
    return {
      push: async (document: IngestDocument) =>
        document.deleted === true
          ? this.tombstoned(source, document.external_id, document)
          : this.take(source, document.external_id, document),
    };
  }

  pushStatement(source: string, pushed: PushItem) {
    return isTombstone(pushed)
      ? this.tombstoned(source, pushed.externalId, wireBody(pushed))
      : this.take(source, pushed.externalId, wireBody(pushed));
  }

  private tombstoned(source: string, id: string, body: unknown) {
    this.take(source, id, body);

    return { action: "marked_missing" as const };
  }

  private take(source: string, id: string, body: unknown) {
    enforceTrue(
      ![...this.refused].some((key) =>
        [key, `${key}#`, `${key}.`].some(
          (at) => id === key || id.startsWith(at),
        ),
      ),
      Error,
      `utopia refused ${id}`,
    );
    const bytes = JSON.stringify(body);

    this.sent.set(source, [...(this.sent.get(source) ?? []), bytes]);
    const before = this.held.get(`${source} ${id}`);

    this.held.set(`${source} ${id}`, bytes);

    return { action: actionOf(before, bytes) };
  }
}

function actionOf(before: string | undefined, bytes: string) {
  if (before === undefined) {
    return "created" as const;
  }

  return before === bytes ? ("unchanged" as const) : ("updated" as const);
}

const SOURCE_KINDS: Record<string, KnowledgeKind> = {
  docs: "docs",
  "test-coverage": "coverage",
  "git-history": "history",
  releases: "history",
  issues: "issues",
  "pull-requests": "issues",
  memories: "memories",
  episodes: "episodes",
};

function scopePrefix(scope: KnowledgeScope): string {
  return "repo" in scope ? `${scope.repo}/` : "org/";
}

knowledgeWriterCases("the Utopia adapter", () => {
  const utopia = new FakeUtopia();

  return {
    writer: utopiaKnowledgeWriter((scope) =>
      utopia.targets(scopePrefix(scope)),
    ),
    refuse: (key) => utopia.refuse(key),
    provisioned: async (scope) => {
      const prefix = scopePrefix(scope);
      const kinds = [...utopia.sent.keys()]
        .filter((source) => source.startsWith(prefix))
        .map((source) => SOURCE_KINDS[source.slice(prefix.length)]!);

      return [...new Set(kinds)];
    },
  };
});

function entriesOf<T extends KnowledgeEntry["type"]>(type: T) {
  return EVERY_REPO_ENTRY.filter(
    (entry): entry is Extract<KnowledgeEntry, { type: T }> =>
      entry.type === type,
  );
}

const [document] = entriesOf("document");
const [report] = entriesOf("test_report");
const [commit] = entriesOf("commit");
const [tag] = entriesOf("tag");
const [release] = entriesOf("release");
const [memory] = entriesOf("memory");
const [episode] = entriesOf("episode");
const DROPPED_REPORT = {
  tests: [
    { id: "x1", name: "counts rounds", file: "src/x.test.ts", startLine: 3 },
    { id: "x2", name: "stops at ten", file: "src/x.test.ts", startLine: 9 },
  ],
  results: [
    { id: "x1", passed: true, covered: [] },
    { id: "x2", passed: true, covered: [] },
  ],
};
const RUNNER_SOURCE = [
  'import { parse } from "./parse.js";',
  "",
  "export function run(input: string): string {",
  "  return parse(input).trim();",
  "}",
  "",
].join("\n");

async function sentBoth(
  today: (targets: UtopiaWriteTargets) => Promise<unknown>,
  port: (writer: ReturnType<typeof utopiaKnowledgeWriter>) => Promise<unknown>,
) {
  const before = new FakeUtopia();
  const after = new FakeUtopia();

  await today(before.targets());
  await port(utopiaKnowledgeWriter(() => after.targets()));

  return { today: before.bodies(), port: after.bodies() };
}

function ledgered(targets: UtopiaWriteTargets) {
  return {
    ...targets.statements,
    ledger: targets.ledger,
    sweepMissing: () => targets.sweep("coverage"),
  };
}

describe("the Utopia adapter sends Utopia the bytes today's mirror sends", () => {
  it("for specs/mirror/spec.md, its text to docs and its statements to test-coverage", async () => {
    const both = await sentBoth(
      (targets) =>
        mirrorDocument(
          {
            text: targets.text("docs"),
            statements: targets.statements,
            ledger: targets.ledger,
            sweepMissing: () => targets.sweep("docs"),
          },
          { repo, ...document!.document },
        ),
      (writer) => writer.write(REPO, [document!]),
    );

    expect(Object.keys(both.port).sort()).toEqual(["docs", "test-coverage"]);
    expect(both.port).toEqual(both.today);
  });

  it("for src/runner.ts parsed by the code ingest's parser, as mirrorCodeFiles sends it from the file's text", async () => {
    const parsed = await extractCodeSymbols(
      extname("src/runner.ts"),
      RUNNER_SOURCE,
    );
    const both = await sentBoth(
      (targets) =>
        mirrorCodeFiles(ledgered(targets), {
          repo,
          files: [{ path: "src/runner.ts", content: RUNNER_SOURCE }],
        }),
      (writer) =>
        writer.write(REPO, [
          { type: "code_file", file: { path: "src/runner.ts", ...parsed } },
        ]),
    );

    expect(Object.keys(both.port)).toEqual(["test-coverage"]);
    expect(both.port).toEqual(both.today);
  });

  it("for a test report of src/runner.test.ts and src/parse.test.ts", async () => {
    const both = await sentBoth(
      (targets) =>
        mirrorTestReport(ledgered(targets), { repo, ...report!.report }),
      (writer) => writer.write(REPO, [report!]),
    );

    expect(Object.keys(both.port)).toEqual(["test-coverage"]);
    expect(both.port).toEqual(both.today);
  });

  it("for commit abc123…, its text to git-history and its statements to test-coverage", async () => {
    const both = await sentBoth(
      (targets) =>
        mirrorCommit(
          { text: targets.text("git-history"), statements: targets.statements },
          repo,
          commit!.commit,
        ),
      (writer) => writer.write(REPO, [commit!]),
    );

    expect(Object.keys(both.port).sort()).toEqual([
      "git-history",
      "test-coverage",
    ]);
    expect(both.port).toEqual(both.today);
  });

  it("for issue 7 and pull request 12, each to the source of its kind", async () => {
    const tracked = entriesOf("tracked");
    const both = await sentBoth(
      async (targets) => {
        for (const one of tracked) {
          await mirrorTrackedEntry(
            {
              text: targets.text(
                one.entry.kind === "pull" ? "pull-requests" : "issues",
              ),
              statements: targets.statements,
            },
            repo,
            one.entry,
          );
        }
      },
      (writer) => writer.write(REPO, tracked),
    );

    expect(Object.keys(both.port).sort()).toEqual([
      "issues",
      "pull-requests",
      "test-coverage",
    ]);
    expect(both.port).toEqual(both.today);
  });

  it("for tag v1.2.0 and its release, written together as today's walk writes them", async () => {
    const both = await sentBoth(
      (targets) =>
        mirrorTagsAndReleases(
          { text: targets.text("releases"), statements: targets.statements },
          repo,
          {
            tags: [tag!.tag],
            releases: [release!.release],
          },
        ),
      (writer) => writer.write(REPO, [tag!, release!]),
    );

    expect(Object.keys(both.port).sort()).toEqual([
      "releases",
      "test-coverage",
    ]);
    expect(both.port).toEqual(both.today);
  });

  it("for memory claude/runner and episode ep-1, each to its memory source", async () => {
    const both = await sentBoth(
      async (targets) => {
        await pushDocuments(targets.memory("memories"), [
          memoryDocument(memory!.memory),
        ]);
        await pushDocuments(targets.memory("episodes"), [
          episodeDocument(episode!.episode),
        ]);
      },
      (writer) => writer.write(REPO, [memory!, episode!]),
    );

    expect(Object.keys(both.port).sort()).toEqual(["episodes", "memories"]);
    expect(both.port).toEqual(both.today);
  });

  it("for removing the spec, src/runner.ts, src/runner.test.ts and memory claude/runner, each tombstoned as today", async () => {
    const parsed = await extractCodeSymbols(
      extname("src/runner.ts"),
      RUNNER_SOURCE,
    );
    const written: KnowledgeEntry[] = [
      document!,
      report!,
      memory!,
      { type: "code_file", file: { path: "src/runner.ts", ...parsed } },
    ];
    const before = new FakeUtopia();
    const after = new FakeUtopia();
    const todayTargets = before.targets();

    await utopiaKnowledgeWriter(() => todayTargets).write(REPO, written);
    await utopiaKnowledgeWriter(() => after.targets()).write(REPO, written);
    before.sent.clear();
    after.sent.clear();

    await unmirrorDocument(
      {
        text: todayTargets.text("docs"),
        statements: todayTargets.statements,
        ledger: todayTargets.ledger,
        sweepMissing: () => todayTargets.sweep("docs"),
      },
      "specs/mirror/spec.md",
    );
    await tombstoneCodeFiles(ledgered(todayTargets), ["src/runner.ts"]);
    await tombstoneTestFiles(ledgered(todayTargets), ["src/runner.test.ts"]);
    await pushDocuments(todayTargets.memory("memories"), [
      memoryDocument({
        agentId: "claude",
        key: "runner",
        value: "",
        createdAt: "",
        live: false,
      }),
    ]);
    await utopiaKnowledgeWriter(() => after.targets()).remove(REPO, [
      { type: "document", path: "specs/mirror/spec.md" },
      { type: "code_file", path: "src/runner.ts" },
      { type: "test_file", path: "src/runner.test.ts" },
      { type: "memory", agentId: "claude", key: "runner" },
    ]);

    expect(Object.keys(after.bodies()).sort()).toEqual([
      "docs",
      "memories",
      "test-coverage",
    ]);
    expect(after.bodies()).toEqual(before.bodies());
  });
});

describe("the Utopia adapter's scopes and sweeps", () => {
  it("names commit:abc123… written to the org's store failed, since that store keeps only memories and episodes", async () => {
    const writer = utopiaKnowledgeWriter(() => new FakeUtopia().targets());
    const outcome = await writer.write({ org: true }, [commit!]);

    expect(outcome.failed).toEqual([
      {
        key: "commit:abc1230000000000000000000000000000000000",
        reason: expect.stringContaining(
          "the org's store keeps only memories and episodes",
        ),
      },
    ]);
  });

  it("names code:src/runner.ts failed when it is removed from the org's store, sending Utopia nothing", async () => {
    const utopia = new FakeUtopia();
    const writer = utopiaKnowledgeWriter(() => utopia.targets());
    const outcome = await writer.remove({ org: true }, [
      { type: "code_file", path: "src/runner.ts" },
    ]);

    expect({
      failed: outcome.failed.map((failure) => failure.key),
      sent: utopia.bodies(),
    }).toEqual({ failed: ["code:src/runner.ts"], sent: {} });
  });

  it("names doc:specs/mirror/spec.md failed when its ledger cannot be read, and still writes issue:7 after it", async () => {
    const utopia = new FakeUtopia();
    const writer = utopiaKnowledgeWriter(() => utopia.targets());

    utopia.breakLedger("specs/mirror/spec.md");
    const outcome = await writer.write(REPO, [
      document!,
      entriesOf("tracked")[0]!,
    ]);

    expect({
      landed: outcome.landed,
      failed: outcome.failed,
    }).toEqual({
      landed: ["issue:7"],
      failed: [
        {
          key: "doc:specs/mirror/spec.md",
          reason: expect.stringContaining(
            "ledger of specs/mirror/spec.md unreadable",
          ),
        },
      ],
    });
  });

  it("records the coverage sweep as owed and names test:src/x.test.ts failed when the sweep after its dropped test fails", async () => {
    const utopia = new FakeUtopia();
    const writer = utopiaKnowledgeWriter(() => utopia.targets());
    const both = DROPPED_REPORT.tests;

    await writer.write(REPO, [{ type: "test_report", report: DROPPED_REPORT }]);
    utopia.sweepFails = true;
    const outcome = await writer.write(REPO, [
      {
        type: "test_report",
        report: {
          tests: both.slice(0, 1),
          results: DROPPED_REPORT.results.slice(0, 1),
        },
      },
    ]);

    expect({
      failed: outcome.failed.map((failure) => failure.key),
      owed: utopia.owed,
    }).toEqual({ failed: ["test:src/x.test.ts"], owed: ["coverage"] });
  });

  it("sweeps docs and coverage, and nothing for history, issues, memories or episodes", async () => {
    const utopia = new FakeUtopia();
    const writer = utopiaKnowledgeWriter(() => utopia.targets());

    for (const kind of [
      "docs",
      "coverage",
      "history",
      "issues",
      "memories",
      "episodes",
    ] as const) {
      await writer.sweep(REPO, kind);
    }

    expect(utopia.swept).toEqual(["docs", "coverage"]);
  });

  it("keeps a backfilled document's statements as pushed once the ledger holds them, as a backfill does today", async () => {
    const utopia = new FakeUtopia();
    const writer = utopiaKnowledgeWriter(() => utopia.targets());

    await writer.write(REPO, [document!]);
    utopia.sent.clear();
    await writer.write(REPO, [document!], { backfill: true });

    expect(Object.keys(utopia.bodies())).toEqual(["docs"]);
  });
});

function codeFile(path: string): KnowledgeEntry {
  return { type: "code_file", file: { path, symbols: [], imports: [] } };
}

const TWO_FILE_REPORT = {
  tests: [
    ...DROPPED_REPORT.tests,
    { id: "y1", name: "counts again", file: "src/y.test.ts", startLine: 2 },
  ],
  results: [...DROPPED_REPORT.results, { id: "y1", passed: true, covered: [] }],
};

function keysOf(outcome: { landed: string[]; failed: Array<{ key: string }> }) {
  return {
    landed: [...outcome.landed].sort(),
    failed: outcome.failed.map((failure) => failure.key),
  };
}

describe("the Utopia adapter keeps each file's failure to its key", () => {
  it("names code:src/b.ts failed when its ledger cannot be read, and lands code:src/a.ts before it and code:src/c.ts after it", async () => {
    const utopia = new FakeUtopia();
    const writer = utopiaKnowledgeWriter(() => utopia.targets());

    utopia.breakLedger("code:src/b.ts");
    const outcome = await writer.write(REPO, [
      codeFile("src/a.ts"),
      codeFile("src/b.ts"),
      codeFile("src/c.ts"),
    ]);

    expect(keysOf(outcome)).toEqual({
      landed: ["code:src/a.ts", "code:src/c.ts"],
      failed: ["code:src/b.ts"],
    });
  });

  it("names test:src/x.test.ts failed when its ledger cannot be read, and lands test:src/y.test.ts of the same report", async () => {
    const utopia = new FakeUtopia();
    const writer = utopiaKnowledgeWriter(() => utopia.targets());

    utopia.breakLedger("test:src/x.test.ts");
    const outcome = await writer.write(REPO, [
      { type: "test_report", report: TWO_FILE_REPORT },
    ]);

    expect(keysOf(outcome)).toEqual({
      landed: ["test:src/y.test.ts"],
      failed: ["test:src/x.test.ts"],
    });
  });

  it("names doc:specs/mirror/spec.md and test:src/x.test.ts failed when their removals cannot read the ledger, and still removes memory claude/runner and test:src/y.test.ts", async () => {
    const utopia = new FakeUtopia();
    const writer = utopiaKnowledgeWriter(() => utopia.targets());

    await writer.write(REPO, [
      document!,
      memory!,
      { type: "test_report", report: TWO_FILE_REPORT },
    ]);
    utopia.breakLedger("specs/mirror/spec.md");
    utopia.breakLedger("test:src/x.test.ts");
    const outcome = await writer.remove(REPO, [
      { type: "document", path: "specs/mirror/spec.md" },
      { type: "memory", agentId: "claude", key: "runner" },
      { type: "test_file", path: "src/x.test.ts" },
      { type: "test_file", path: "src/y.test.ts" },
    ]);

    expect(keysOf(outcome)).toEqual({
      landed: ["memory:claude/runner", "test:src/y.test.ts"],
      failed: ["doc:specs/mirror/spec.md", "test:src/x.test.ts"],
    });
  });

  it("records the coverage sweep as owed once, and names test:src/x.test.ts failed, when the sweep after removing it fails", async () => {
    const utopia = new FakeUtopia();
    const writer = utopiaKnowledgeWriter(() => utopia.targets());

    await writer.write(REPO, [{ type: "test_report", report: DROPPED_REPORT }]);
    utopia.sweepFails = true;
    const outcome = await writer.remove(REPO, [
      { type: "test_file", path: "src/x.test.ts" },
    ]);

    expect({ ...keysOf(outcome), owed: utopia.owed }).toEqual({
      landed: [],
      failed: ["test:src/x.test.ts"],
      owed: ["coverage"],
    });
  });

  it("records the docs sweep as owed, and names doc:specs/mirror/spec.md failed, when the sweep after removing it fails", async () => {
    const utopia = new FakeUtopia();
    const writer = utopiaKnowledgeWriter(() => utopia.targets());

    await writer.write(REPO, [document!]);
    utopia.sweepFails = true;
    const outcome = await writer.remove(REPO, [
      { type: "document", path: "specs/mirror/spec.md" },
    ]);

    expect({ ...keysOf(outcome), owed: utopia.owed.length }).toEqual({
      landed: [],
      failed: ["doc:specs/mirror/spec.md"],
      owed: 1,
    });
  });

  it("names commit:abc123… failed when its text lands in git-history but its statements are refused", async () => {
    const utopia = new FakeUtopia();
    const targets = utopia.targets();
    const writer = utopiaKnowledgeWriter(() => ({
      ...targets,
      statements: {
        push: async () => {
          throw new Error("utopia answered 503 to the statement");
        },
      },
    }));
    const outcome = await writer.write(REPO, [commit!]);

    expect({
      ...keysOf(outcome),
      text: Object.keys(utopia.bodies()),
    }).toEqual({
      landed: [],
      failed: ["commit:abc1230000000000000000000000000000000000"],
      text: ["git-history"],
    });
  });

  it("reads src/a.test.ts at the document's commit through readTest, for a statement whose link names no title", async () => {
    const utopia = new FakeUtopia();
    const reads: string[] = [];
    const writer = utopiaKnowledgeWriter(() => ({
      ...utopia.targets(),
      readTest: async (path: string, at: string) => {
        reads.push(`${path}@${at}`);

        return null;
      },
    }));

    await writer.write(REPO, [
      {
        type: "document",
        document: {
          path: "specs/mirror/spec.md",
          content:
            "## Chain\n\n- FR1 — Pushed. ([validated by `a.test.ts:3`](src/a.test.ts#L2))\n",
          commit: "c0ffee0000000000000000000000000000000000",
          kind: "spec",
        },
      },
    ]);

    expect(reads).toEqual([
      "src/a.test.ts@c0ffee0000000000000000000000000000000000",
    ]);
  });

  it("names code:src/b.ts failed when its removal cannot read the ledger, and removes code:src/a.ts before it and code:src/c.ts after it", async () => {
    const utopia = new FakeUtopia();
    const writer = utopiaKnowledgeWriter(() => utopia.targets());

    utopia.breakLedger("code:src/b.ts");
    const outcome = await writer.remove(
      REPO,
      ["src/a.ts", "src/b.ts", "src/c.ts"].map((path) => ({
        type: "code_file" as const,
        path,
      })),
    );

    expect(keysOf(outcome)).toEqual({
      landed: ["code:src/a.ts", "code:src/c.ts"],
      failed: ["code:src/b.ts"],
    });
  });
});

describe("the Utopia adapter's one sweep after the files of a turn", () => {
  const BOTH_GONE = [
    { type: "code_file" as const, path: "src/a.ts" },
    { type: "test_file" as const, path: "src/x.test.ts" },
  ];

  async function writtenBoth() {
    const utopia = new FakeUtopia();
    const writer = utopiaKnowledgeWriter(() => utopia.targets());

    await writer.write(REPO, [
      codeFile("src/a.ts"),
      { type: "test_report", report: DROPPED_REPORT },
    ]);

    return { utopia, writer };
  }

  it("sweeps coverage once after removing src/a.ts and src/x.test.ts together", async () => {
    const { utopia, writer } = await writtenBoth();
    const outcome = await writer.remove(REPO, BOTH_GONE);

    expect({ ...keysOf(outcome), swept: utopia.swept }).toEqual({
      landed: ["code:src/a.ts", "test:src/x.test.ts"],
      failed: [],
      swept: ["coverage"],
    });
  });

  it("records one owed sweep, and names code:src/a.ts and test:src/x.test.ts failed, when the one sweep after removing both fails", async () => {
    const { utopia, writer } = await writtenBoth();

    utopia.sweepFails = true;
    const outcome = await writer.remove(REPO, BOTH_GONE);

    expect({ ...keysOf(outcome), owed: utopia.owed }).toEqual({
      landed: [],
      failed: ["code:src/a.ts", "test:src/x.test.ts"],
      owed: ["coverage"],
    });
  });

  it("still removes memory claude/runner after the sweep of the removed doc:specs/mirror/spec.md failed", async () => {
    const utopia = new FakeUtopia();
    const writer = utopiaKnowledgeWriter(() => utopia.targets());

    await writer.write(REPO, [document!, memory!]);
    utopia.sweepFails = true;
    const outcome = await writer.remove(REPO, [
      { type: "document", path: "specs/mirror/spec.md" },
      { type: "memory", agentId: "claude", key: "runner" },
    ]);

    expect(keysOf(outcome)).toEqual({
      landed: ["memory:claude/runner"],
      failed: ["doc:specs/mirror/spec.md"],
    });
  });

  it("tombstones memory claude/runner without a sweep when it is removed", async () => {
    const utopia = new FakeUtopia();
    const writer = utopiaKnowledgeWriter(() => utopia.targets());

    await writer.write(REPO, [memory!]);
    const outcome = await writer.remove(REPO, [
      { type: "memory", agentId: "claude", key: "runner" },
    ]);

    expect({ ...keysOf(outcome), swept: utopia.swept }).toEqual({
      landed: ["memory:claude/runner"],
      failed: [],
      swept: [],
    });
  });

  it("sends memory claude/runner written as no longer live as its tombstone, as a deleted memory is pushed today", async () => {
    const gone = { ...memory!.memory, live: false };
    const both = await sentBoth(
      (targets) =>
        pushDocuments(targets.memory("memories"), [memoryDocument(gone)]),
      (writer) => writer.write(REPO, [{ type: "memory", memory: gone }]),
    );

    expect(Object.keys(both.port)).toEqual(["memories"]);
    expect(both.port).toEqual(both.today);
  });

  it("keeps the ledger's reason for code:src/b.ts, and names test:src/x.test.ts failed by the sweep, when the sweep after both fails", async () => {
    const { utopia, writer } = await writtenBoth();

    utopia.breakLedger("code:src/b.ts");
    utopia.sweepFails = true;
    const outcome = await writer.remove(REPO, [
      { type: "code_file", path: "src/b.ts" },
      { type: "test_file", path: "src/x.test.ts" },
    ]);

    expect(outcome.failed).toEqual([
      {
        key: "code:src/b.ts",
        reason: expect.stringContaining("ledger of code:src/b.ts unreadable"),
      },
      {
        key: "test:src/x.test.ts",
        reason: expect.stringContaining("utopia answered 503 to the sweep"),
      },
    ]);
  });

  it("sweeps coverage once after a write in which src/x.test.ts and src/y.test.ts each drop a test", async () => {
    const utopia = new FakeUtopia();
    const writer = utopiaKnowledgeWriter(() => utopia.targets());
    const tests = [
      ...DROPPED_REPORT.tests,
      { id: "y1", name: "counts again", file: "src/y.test.ts", startLine: 2 },
      { id: "y2", name: "stops again", file: "src/y.test.ts", startLine: 8 },
    ];
    const results = tests.map(({ id }) => ({ id, passed: true, covered: [] }));
    const kept = new Set(["x1", "y1"]);

    await writer.write(REPO, [
      { type: "test_report", report: { tests, results } },
    ]);
    await writer.write(REPO, [
      {
        type: "test_report",
        report: {
          tests: tests.filter(({ id }) => kept.has(id)),
          results: results.filter(({ id }) => kept.has(id)),
        },
      },
    ]);

    expect(utopia.swept).toEqual(["coverage"]);
  });

  it("names test:src/x.test.ts landed once and failed once when a write names it in two reports, the first dropping a test and the second refused", async () => {
    const utopia = new FakeUtopia();
    const writer = utopiaKnowledgeWriter(() => utopia.targets());

    await writer.write(REPO, [{ type: "test_report", report: DROPPED_REPORT }]);
    const first = {
      tests: DROPPED_REPORT.tests.slice(0, 1),
      results: DROPPED_REPORT.results.slice(0, 1),
    };
    const second = {
      tests: [
        { id: "x9", name: "refused", file: "src/x.test.ts", startLine: 20 },
      ],
      results: [{ id: "x9", passed: true, covered: [] }],
    };

    utopia.refuse("test:src/x.test.ts#l20");
    const outcome = await writer.write(REPO, [
      { type: "test_report", report: first },
      { type: "test_report", report: second },
    ]);

    expect({
      landed: outcome.landed,
      failed: outcome.failed.map((failure) => failure.key),
    }).toEqual({
      landed: ["test:src/x.test.ts"],
      failed: ["test:src/x.test.ts"],
    });
  });

  it("names code:src/new.ts failed too, though it dropped nothing, when the one sweep after it and the dropped test of src/x.test.ts fails", async () => {
    const utopia = new FakeUtopia();
    const writer = utopiaKnowledgeWriter(() => utopia.targets());

    await writer.write(REPO, [{ type: "test_report", report: DROPPED_REPORT }]);
    utopia.sweepFails = true;
    const outcome = await writer.write(REPO, [
      codeFile("src/new.ts"),
      {
        type: "test_report",
        report: {
          tests: DROPPED_REPORT.tests.slice(0, 1),
          results: DROPPED_REPORT.results.slice(0, 1),
        },
      },
    ]);

    expect(keysOf(outcome)).toEqual({
      landed: [],
      failed: ["code:src/new.ts", "test:src/x.test.ts"],
    });
  });
});
