import { describe, it, expect } from "vitest";
import { docDocument } from "../../../domain/utopia/docs/doc-text.js";
import type {
  SearchHit,
  SearchPage,
} from "../../../domain/utopia/read-shapes.js";
import type { SearchWindow, UtopiaReads } from "../../utopia/utopia-reads.js";
import { utopiaArmOf, utopiaSectionReader } from "./context-assembly-utopia.js";
import {
  NO_KNOWLEDGE_LAYER,
  type KnowledgeKind,
  type KnowledgeLayer,
} from "./knowledge-port.js";
import { utopiaDocuments } from "./context-assembly-utopia-documents.js";
import type { UtopiaMemoryRead } from "./context-assembly-utopia-memory.js";
import { asKnowledgeHits, utopiaArmOver } from "./test-helpers/utopia-arm.js";

const DOCS = "9e8d7c6b-5a49-4382-b1a0-f9e8d7c6b533";
const SPEC = "specs/utopia-graph-mirror/spec.md";
const EVALS_SPEC = "specs/context-evals/spec.md";

function firstChunk(
  path: string,
  kind: "spec" | "adr" | "doc",
  file: string,
): string {
  return docDocument({ repo: "re-cinq/lore", path, content: file, kind })
    .content as string;
}

function hit(
  externalId: string,
  text: string,
  score: number,
  options: { seq?: number; sourceId?: string } = {},
): SearchHit {
  return {
    chunkId: `chunk-${externalId}-${options.seq ?? 0}`,
    documentId: `document-${externalId}`,
    seq: options.seq ?? 0,
    text,
    filename: externalId,
    sourceId: options.sourceId ?? DOCS,
    externalId,
    score,
    bm25Rank: 1,
    vectorRank: null,
  };
}

const REPO_FILTER = {
  types: new Set(["spec", "doc"]),
  limit: 5,
};

const specFirst = firstChunk(
  SPEC,
  "spec",
  "# Utopia graph mirror\n\nA 404 reads as no document.",
);

describe("utopiaDocuments", () => {
  it("joins three chunks of one spec into one item in the order they stand in the file, the location lines of the first dropped", () => {
    const hits = [
      hit(`doc:${SPEC}`, "The second page starts at offset 50.", 0.032, {
        seq: 2,
      }),
      hit(`doc:${SPEC}`, specFirst, 0.03, { seq: 0 }),
      hit(
        `doc:${SPEC}`,
        "A search page carries its hits in rank order.",
        0.029,
        { seq: 1 },
      ),
    ];

    expect(
      utopiaDocuments(asKnowledgeHits(hits, { [DOCS]: "docs" }), REPO_FILTER),
    ).toMatchObject([
      {
        text: "# Utopia graph mirror\n\nA 404 reads as no document.\nA search page carries its hits in rank order.\nThe second page starts at offset 50.",
        source_path: SPEC,
        content_type: "spec",
        score: 1,
      },
    ]);
  });

  it("scores the spec whose best hit is 0.032 at 1 and the one whose best is 0.016 at 0.5", () => {
    const hits = [
      hit(`doc:${SPEC}`, specFirst, 0.032),
      hit(
        `doc:${EVALS_SPEC}`,
        firstChunk(EVALS_SPEC, "spec", "# Context evals"),
        0.016,
      ),
    ];

    expect(
      utopiaDocuments(
        asKnowledgeHits(hits, { [DOCS]: "docs" }),
        REPO_FILTER,
      ).map(({ source_path, score }) => ({
        source_path,
        score,
      })),
    ).toEqual([
      { source_path: SPEC, score: 1 },
      { source_path: EVALS_SPEC, score: 0.5 },
    ]);
  });

  it("renders README.md's chunk as one doc item whose text starts at the file", () => {
    const hits = [
      hit(
        "doc:README.md",
        firstChunk("README.md", "doc", "# Lore\n\nRun install.sh once."),
        0.032,
      ),
    ];

    expect(
      utopiaDocuments(asKnowledgeHits(hits, { [DOCS]: "docs" }), REPO_FILTER),
    ).toMatchObject([
      {
        text: "# Lore\n\nRun install.sh once.",
        source_path: "README.md",
        content_type: "doc",
        score: 1,
      },
    ]);
  });

  it("drops hits from another source_id and items of the docs source that are no doc: document", () => {
    const hits = [
      hit(`doc:${SPEC}`, specFirst, 0.032, { sourceId: "a-test-runs-source" }),
      hit(`stmt:${SPEC}#0000`, '{"external_id":"stmt:x"}', 0.03),
      hit(`doc:${EVALS_SPEC}`, firstChunk(EVALS_SPEC, "spec", "Kept."), 0.02),
    ];

    expect(
      utopiaDocuments(
        asKnowledgeHits(hits, { [DOCS]: "docs" }),
        REPO_FILTER,
      ).map((document) => document.source_path),
    ).toEqual([EVALS_SPEC]);
  });
});

function searchOver(
  hits: SearchHit[],
  windows: SearchWindow[] = [],
): UtopiaReads {
  return {
    documentsByExternalIds: async () => null,
    search: async (_kbId, _q, window): Promise<SearchPage> => {
      windows.push(window);

      return {
        hits: hits.slice(window.offset, window.offset + window.topK),
        hasMore: hits.length > window.offset + window.topK,
        vectorUsed: true,
      };
    },
    documentByExternalId: async () => null,
  };
}

const ADR = "adrs/ADR-052-code-to-spec-graph-mirrored-in-utopia.md";
const SPEC_THEN_ADR = [
  ...Array.from({ length: 50 }, () => hit(`doc:${SPEC}`, specFirst, 0.03)),
  hit(
    `doc:${ADR}`,
    firstChunk(ADR, "adr", "# ADR-052: Code-to-spec graph mirrored in Utopia"),
    0.025,
  ),
];

describe("utopiaSectionReader", () => {
  it("fetches a second page at offset 50 only when hasMore and adrs is under its limit", async () => {
    const windows: SearchWindow[] = [];
    const read = utopiaSectionReader(
      utopiaArmOver({
        reads: searchOver(SPEC_THEN_ADR, windows),
        kbId: "kb-1",
        docsSourceId: DOCS,
      }),
      "how are ADRs mirrored",
    );

    const repo = await read({
      header: "Conventions",
      source: "repo",
      priority: 1,
    });
    const windowsForRepo = windows.length;
    const adrs = await read({
      header: "Architecture Decisions",
      source: "adrs",
      priority: 2,
    });

    expect({
      windowsForRepo,
      windows,
      repo: repo.sources.map((document) => document.source_path),
      adrs: adrs.sources.map((document) => document.source_path),
    }).toEqual({
      windowsForRepo: 2,
      windows: [
        { topK: 50, offset: 0 },
        { topK: 50, offset: 50 },
      ],
      repo: [SPEC],
      adrs: [ADR],
    });
  });
});

describe("utopiaSectionReader section limits", () => {
  const docHits = (paths: string[], kind: "spec" | "adr") =>
    paths.map((path, rank) =>
      hit(
        `doc:${path}`,
        firstChunk(path, kind, `# ${path}`),
        0.05 - rank / 1000,
      ),
    );
  const specs = ["a", "b", "c", "d", "e"].map(
    (name) => `specs/${name}/spec.md`,
  );
  const adrs = ["1", "2", "3"].map((n) => `adrs/ADR-00${n}-x.md`);
  const read = (source: "repo" | "adrs", query = "how are ADRs mirrored") =>
    utopiaSectionReader(
      utopiaArmOver({
        reads: searchOver([...docHits(specs, "spec"), ...docHits(adrs, "adr")]),
        kbId: "kb-1",
        docsSourceId: DOCS,
      }),
      query,
    )({ header: source, source, priority: 1 });

  it("keeps specs a, b and c of five ranked spec hits under repo, and ADR-001 and ADR-002 of three under adrs", async () => {
    const [repo, adrSection] = await Promise.all([read("repo"), read("adrs")]);

    expect({
      repo: repo.sources.map((document) => document.source_path),
      adrs: adrSection.sources.map((document) => document.source_path),
    }).toEqual({ repo: specs.slice(0, 3), adrs: adrs.slice(0, 2) });
  });

  it("keeps no spec under repo when the best ADR hit is 0.05 and the specs score 0.03, under three quarters of it", async () => {
    const weakSpecs = specs.map((path) =>
      hit(`doc:${path}`, firstChunk(path, "spec", `# ${path}`), 0.03),
    );
    const repo = await utopiaSectionReader(
      utopiaArmOver({
        reads: searchOver([...docHits(adrs, "adr"), ...weakSpecs]),
        kbId: "kb-1",
        docsSourceId: DOCS,
      }),
      "how are ADRs mirrored",
    )({ header: "repo", source: "repo", priority: 1 });

    expect(repo).toEqual({ sources: [], status: "empty" });
  });

  it("keeps all five specs under repo and all three ADRs under adrs when the ticket names files in three areas", async () => {
    const ticket =
      "Change apps/stations/src/work/tick.ts, libs/shared/src/domain/loop.ts and apps/web-ui/src/app/Board.tsx";
    const [repo, adrSection] = await Promise.all([
      read("repo", ticket),
      read("adrs", ticket),
    ]);

    expect({
      repo: repo.sources.map((document) => document.source_path),
      adrs: adrSection.sources.map((document) => document.source_path),
    }).toEqual({ repo: specs, adrs });
  });
});

describe("utopiaSectionReader code", () => {
  const COVERAGE = "c0c0c0c0-5a49";
  const FOOTER = "libs/shared/src/domain/pr-body.ts";
  const tuple = (rows: unknown[], entities: unknown[], id: string) =>
    JSON.stringify({ e: entities, s: rows, external_id: id });
  const attr = (subject: string, phrase: string, value: string) => [
    null,
    subject,
    phrase,
    null,
    value,
    {},
    null,
    null,
  ];
  const codeText = tuple(
    [
      attr("f", "path", FOOTER),
      [null, "f", "defines", "f#prFooter", null, {}, null, null],
      attr("f#prFooter", "symbol", "prFooter"),
      attr("f#prFooter", "kind", "function"),
      attr("f#prFooter", "line_start", "20"),
      attr("f#prFooter", "line_end", "31"),
    ],
    [["f", "SourceFile", true]],
    `code:${FOOTER}`,
  );
  const stmtText = tuple(
    [attr("s", "text", "A PR footer names its task.")],
    [["s", "Statement", true]],
    `stmt:${SPEC}#0146`,
  );
  const hits = [
    hit(`code:${FOOTER}`, codeText, 0.032, { sourceId: COVERAGE }),
    hit(`code:stale.ts`, codeText, 0.04, { sourceId: "test-coverage-unused" }),
    hit(`stmt:${SPEC}#0146`, stmtText, 0.016, { sourceId: COVERAGE }),
    hit(`doc:${SPEC}`, specFirst, 0.03),
  ];
  const read = utopiaSectionReader(
    utopiaArmOver({
      reads: searchOver(hits),
      kbId: "kb-1",
      docsSourceId: DOCS,
      coverageSourceId: COVERAGE,
    }),
    "prFooter",
  );
  const section = (source: string) =>
    ({ source }) as Parameters<ReturnType<typeof utopiaSectionReader>>[0];

  it("fills code with libs/shared/src/domain/pr-body.ts and prFooter at L20-L31 from the code: hit of the coverage source, the set-aside copy's stale.ts left out", async () => {
    expect(await read(section("code"))).toMatchObject({
      status: "ok",
      sources: [
        {
          text: `${FOOTER}\n  function prFooter (L20-L31)`,
          source_path: FOOTER,
          content_type: "code",
          score: 1,
        },
      ],
    });
  });

  it("answers coupling disabled from the search, the stmt: hit left out, since coupling reads the trace port", async () => {
    expect(await read(section("coupling"))).toEqual({
      status: "disabled",
      sources: [],
    });
  });

  it("asks for both pages at once for code, the second window before the first page answers", async () => {
    const windows: SearchWindow[] = [];
    const reads = searchOver(hits, windows);
    let windowsBeforeAnyAnswer = -1;
    const answeringLater: UtopiaReads = {
      ...reads,
      search: async (kbId, q, window) => {
        const page = await reads.search(kbId, q, window);

        await new Promise((resolve) => setTimeout(resolve, 0));
        windowsBeforeAnyAnswer =
          windowsBeforeAnyAnswer < 0 ? windows.length : windowsBeforeAnyAnswer;

        return page;
      },
    };
    const eager = utopiaSectionReader(
      utopiaArmOver({
        reads: answeringLater,
        kbId: "kb-1",
        docsSourceId: DOCS,
        coverageSourceId: COVERAGE,
      }),
      "prFooter",
    );

    await eager(section("code"));

    expect({ windowsBeforeAnyAnswer, windows }).toEqual({
      windowsBeforeAnyAnswer: 2,
      windows: [
        { topK: 50, offset: 0 },
        { topK: 50, offset: 50 },
      ],
    });
  });

  it("leaves code out and asks Utopia nothing when the repo has no test-coverage source", async () => {
    const windows: SearchWindow[] = [];
    const bare = utopiaSectionReader(
      utopiaArmOver({
        reads: searchOver(hits, windows),
        kbId: "kb-1",
        docsSourceId: DOCS,
      }),
      "prFooter",
    );

    expect({ code: await bare(section("code")), windows }).toEqual({
      code: { sources: [], status: "disabled" },
      windows: [],
    });
  });

  it("answers empty for code when the search holds no code: hit", async () => {
    const none = utopiaSectionReader(
      utopiaArmOver({
        reads: searchOver([]),
        kbId: "kb-1",
        docsSourceId: DOCS,
        coverageSourceId: COVERAGE,
      }),
      "prFooter",
    );

    expect(await none(section("code"))).toEqual({
      sources: [],
      status: "empty",
    });
  });
});

describe("utopiaSectionReader memories and episodes", () => {
  const memoryHit = (
    source: "memory" | "episode",
    key: string,
    score: number,
  ) => ({
    key,
    value: `${key} text`,
    score,
    agent_id: "a",
    source,
    backend: "utopia" as const,
  });
  const noSearch: UtopiaReads = {
    documentsByExternalIds: async () => null,
    async search() {
      return { hits: [], hasMore: false, vectorUsed: true };
    },
    async documentByExternalId() {
      return null;
    },
  };
  const armWith = (memories?: UtopiaMemoryRead) =>
    utopiaArmOver({
      reads: noSearch,
      kbId: "kb",
      docsSourceId: DOCS,
      memories,
    });
  const section = (source: string) =>
    ({
      source,
    }) as Parameters<ReturnType<typeof utopiaSectionReader>>[0];

  it("fills memories with the deployNote memory hit and episodes with the episode hit of one search for 'deploy with deployNote'", async () => {
    const asked: [string, number][] = [];
    const reader = utopiaSectionReader(
      armWith(async (query, limit) => {
        asked.push([query, limit]);

        return [
          memoryHit("memory", "deployNote", 1),
          memoryHit("episode", "deployNote-7", 0.5),
        ];
      }),
      "deploy with deployNote",
    );
    const [memories, episodes] = await Promise.all([
      reader(section("memories")),
      reader(section("episodes")),
    ]);

    expect({
      asked,
      memories: memories.sources.map(({ text, source_path }) => ({
        text,
        source_path,
      })),
      episodes: episodes.sources.map(({ text, content_type }) => ({
        text,
        content_type,
      })),
      statuses: [memories.status, episodes.status],
    }).toEqual({
      asked: [["deploy with deployNote", 30]],
      memories: [
        {
          text: "**deployNote** (memory): deployNote text",
          source_path: "deployNote",
        },
      ],
      episodes: [
        {
          text: "**deployNote-7**: deployNote-7 text",
          content_type: "episode",
        },
      ],
      statuses: ["ok", "ok"],
    });
  });

  it("answers disabled for memories when the arm has no memory search", async () => {
    expect(
      await utopiaSectionReader(armWith(), "deploy")(section("memories")),
    ).toEqual({
      sources: [],
      status: "disabled",
    });
  });

  it("answers disabled for episodes when no base holds a memory source", async () => {
    const reader = utopiaSectionReader(
      armWith(async () => null),
      "deploy",
    );

    expect(await reader(section("episodes"))).toEqual({
      sources: [],
      status: "disabled",
    });
  });

  it("answers empty for episodes when the search found memories only", async () => {
    const reader = utopiaSectionReader(
      armWith(async () => [memoryHit("memory", "note", 1)]),
      "deploy",
    );

    expect(await reader(section("episodes"))).toEqual({
      sources: [],
      status: "empty",
    });
  });
});

describe("utopiaSectionReader code search by the ticket's names (FR13.9)", () => {
  const COVERAGE = "c0c0c0c0-5a49";
  const FOOTER = "libs/shared/src/domain/pr-body.ts";
  const codeText = JSON.stringify({
    e: [["f", "SourceFile", true]],
    s: [
      [null, "f", "path", null, FOOTER, {}, null, null],
      [null, "f", "defines", "f#prFooter", null, {}, null, null],
      [null, "f#prFooter", "symbol", null, "prFooter", {}, null, null],
      [null, "f#prFooter", "line_start", null, "20", {}, null, null],
      [null, "f#prFooter", "line_end", null, "31", {}, null, null],
    ],
    external_id: `code:${FOOTER}`,
  });
  const TICKET = `Footer names the task\n\nEdit \`${FOOTER}\` so prFooter adds the Refs line.`;
  const section = (source: string) =>
    ({ source }) as Parameters<ReturnType<typeof utopiaSectionReader>>[0];
  const searchByQuery = (asked: string[]): UtopiaReads => ({
    documentsByExternalIds: async () => null,
    search: async (_kbId, q): Promise<SearchPage> => {
      asked.push(q);

      return {
        hits:
          q === "pr-body.ts pr-body prFooter"
            ? [hit(`code:${FOOTER}`, codeText, 0.02, { sourceId: COVERAGE })]
            : [hit(`doc:${SPEC}`, specFirst, 0.03)],
        hasMore: false,
        vectorUsed: true,
      };
    },
    documentByExternalId: async () => null,
  });

  it("asks a second search 'pr-body.ts pr-body prFooter' for code, both its pages at once, and fills it with pr-body.ts, while repo reads the ticket's own search", async () => {
    const asked: string[] = [];
    const read = utopiaSectionReader(
      utopiaArmOver({
        reads: searchByQuery(asked),
        kbId: "kb-1",
        docsSourceId: DOCS,
        coverageSourceId: COVERAGE,
      }),
      TICKET,
    );
    const [code, repo] = await Promise.all([
      read(section("code")),
      read(section("repo")),
    ]);

    expect({
      asked: [...new Set(asked)].sort(),
      code: code.sources.map(({ source_path }) => source_path),
      repo: repo.sources.map(({ source_path }) => source_path),
    }).toEqual({
      asked: [TICKET, "pr-body.ts pr-body prFooter"],
      code: [FOOTER],
      repo: [SPEC],
    });
  });

  it("reads code from the ticket's own search when the ticket names no file or symbol", async () => {
    const asked: string[] = [];
    const read = utopiaSectionReader(
      utopiaArmOver({
        reads: searchByQuery(asked),
        kbId: "kb-1",
        docsSourceId: DOCS,
        coverageSourceId: COVERAGE,
      }),
      "Make the digest shorter.",
    );

    await Promise.all([read(section("code")), read(section("repo"))]);

    expect([...new Set(asked)]).toEqual(["Make the digest shorter."]);
  });
});

describe("utopiaSectionReader memories filtered to the ticket's names (FR13.9)", () => {
  const memoryHit = (key: string, value: string, score: number) => ({
    key,
    value,
    score,
    agent_id: "a",
    source: "memory" as const,
    backend: "utopia" as const,
  });
  const noSearch: UtopiaReads = {
    documentsByExternalIds: async () => null,
    async search() {
      return { hits: [], hasMore: false, vectorUsed: true };
    },
    async documentByExternalId() {
      return null;
    },
  };
  const found = [
    memoryHit("dod/4012", "triage failed label on a credit failure", 1),
    memoryHit("board-pill", "Board.ts draws one pill per loop", 0.9),
    memoryHit("dod/3990", "execution images are built by hand", 0.8),
    memoryHit("loop-paused", "LoopPaused.tsx has the resume button", 0.7),
    memoryHit("session-1", "mentions loopEnabled in passing", 0.6),
    memoryHit("session-2", "loopEnabled reads each loop's own key", 0.5),
  ];
  const read = (query: string) =>
    utopiaSectionReader(
      utopiaArmOver({
        reads: noSearch,
        kbId: "kb",
        docsSourceId: DOCS,
        memories: async () => found,
      }),
      query,
    )({ source: "memories" } as Parameters<
      ReturnType<typeof utopiaSectionReader>
    >[0]);

  it("keeps the three best memories that name board.ts, LoopPaused.tsx or loopEnabled and drops the DoD runs of other tickets", async () => {
    const memories = await read(
      "Pause on the pill\n\nEdit `apps/web-ui/src/app/loops/board/board.ts`, reuse LoopPaused.tsx and loopEnabled.",
    );

    expect(memories.sources.map(({ source_path }) => source_path)).toEqual([
      "board-pill",
      "loop-paused",
      "session-1",
    ]);
  });

  it("keeps no memory when the ticket names no file or symbol", async () => {
    const memories = await read("Make the digest shorter.");

    expect(memories).toEqual({ sources: [], status: "empty" });
  });
});

describe("utopiaSectionReader doc items widened from the stored document (FR13.10)", () => {
  const PAUSE_SPEC = "specs/loop-pause/spec.md";
  const stored = firstChunk(
    PAUSE_SPEC,
    "spec",
    "# Loop pause\n\n## Requirements\n\n- FR4 — A paused loop's pill shows the reason, since when, and until when if the pause has an end.\n- FR5 — Resuming a loop deletes its pause row.\n",
  );
  const section = (source: string) =>
    ({ source }) as Parameters<ReturnType<typeof utopiaSectionReader>>[0];
  const reads = (document: string | null, asked: string[]): UtopiaReads => ({
    documentsByExternalIds: async () => null,
    search: async (): Promise<SearchPage> => ({
      hits: [
        hit(`doc:${PAUSE_SPEC}`, "until when if the pause has an end.", 0.03, {
          seq: 3,
        }),
      ],
      hasMore: false,
      vectorUsed: true,
    }),
    documentByExternalId: async (_kb, sourceId, externalId) => {
      asked.push(`${sourceId} ${externalId}`);

      return document === null
        ? null
        : {
            id: "d1",
            externalId,
            filename: PAUSE_SPEC,
            status: "ready",
            docTime: null,
            version: 2,
            content: document,
          };
    },
  });

  it("reads specs/loop-pause/spec.md from the docs source and gives the whole FR4 line under its heading instead of the cut chunk", async () => {
    const asked: string[] = [];
    const repo = await utopiaSectionReader(
      utopiaArmOver({
        reads: reads(stored, asked),
        kbId: "kb",
        docsSourceId: DOCS,
      }),
      "pause pill",
    )(section("repo"));

    expect({ asked, texts: repo.sources.map(({ text }) => text) }).toEqual({
      asked: [`${DOCS} doc:${PAUSE_SPEC}`],
      texts: [
        "## Requirements\n- FR4 — A paused loop's pill shows the reason, since when, and until when if the pause has an end.",
      ],
    });
  });

  it("keeps the chunk as it came when reading the stored document fails", async () => {
    const failing: UtopiaReads = {
      ...reads(stored, []),
      documentByExternalId: async () =>
        Promise.reject(new Error("utopia answered 500")),
    };
    const repo = await utopiaSectionReader(
      utopiaArmOver({ reads: failing, kbId: "kb", docsSourceId: DOCS }),
      "pause pill",
    )(section("repo"));

    expect(repo.sources.map(({ text }) => text)).toEqual([
      "until when if the pause has an end.",
    ]);
  });

  it("rejects the repo section when the search of the documents fails, instead of reading it as empty", async () => {
    const down: UtopiaReads = {
      ...reads(stored, []),
      search: async () => Promise.reject(new Error("utopia answered 503")),
    };

    await expect(
      utopiaSectionReader(
        utopiaArmOver({ reads: down, kbId: "kb", docsSourceId: DOCS }),
        "pause pill",
      )(section("repo")),
    ).rejects.toThrow("utopia answered 503");
  });

  it("keeps the chunk as it came when the stored document is gone", async () => {
    const repo = await utopiaSectionReader(
      utopiaArmOver({ reads: reads(null, []), kbId: "kb", docsSourceId: DOCS }),
      "pause pill",
    )(section("repo"));

    expect(repo.sources.map(({ text }) => text)).toEqual([
      "until when if the pause has an end.",
    ]);
  });
});

describe("utopiaArmOf", () => {
  const holding = (
    held: (kinds: readonly KnowledgeKind[]) => Promise<KnowledgeKind[]>,
  ): KnowledgeLayer => ({
    ...NO_KNOWLEDGE_LAYER,
    holds: async (_scope, kinds = []) => held(kinds),
  });

  it("answers no arm for re-cinq/lore when its settings cannot be read, as for a repo without a mirror", async () => {
    const layer = holding(async () =>
      Promise.reject(new Error("connection terminated")),
    );

    expect(await utopiaArmOf(layer, "re-cinq/lore")).toBeNull();
  });

  it("fails when re-cinq/lore holds docs but its coverage source cannot be looked up", async () => {
    const layer = holding(async (kinds) =>
      kinds.includes("coverage")
        ? Promise.reject(new Error("connection terminated"))
        : ["docs"],
    );

    await expect(utopiaArmOf(layer, "re-cinq/lore")).rejects.toThrow(
      "connection terminated",
    );
  });

  it("answers no arm for a repo that holds coverage and history but no docs yet", async () => {
    const layer = holding(async (kinds) =>
      kinds.filter((kind) => kind === "coverage" || kind === "history"),
    );

    expect(await utopiaArmOf(layer, "re-cinq/lore")).toBeNull();
  });

  it("asks re-cinq/lore's store for docs, then for docs, coverage and history only", async () => {
    const asked: (readonly KnowledgeKind[])[] = [];
    const layer = holding(async (kinds) => {
      asked.push(kinds);

      return [...kinds];
    });

    const arm = await utopiaArmOf(layer, "re-cinq/lore");

    expect({ asked, held: [...(arm?.held ?? [])] }).toEqual({
      asked: [["docs"], ["docs", "coverage", "history"]],
      held: ["docs", "coverage", "history"],
    });
  });

  const linkedReposHolding = (
    held: (repo: string) => Promise<KnowledgeKind[]>,
  ): KnowledgeLayer => ({
    ...NO_KNOWLEDGE_LAYER,
    holds: async (scope, kinds = []) =>
      "repo" in scope && scope.repo !== "re-cinq/the-expert-ui"
        ? held(scope.repo)
        : [...kinds],
  });
  const linkedRepos = ["re-cinq/HALEngine", "re-cinq/the-expert-api"];

  it("keeps re-cinq/HALEngine in linked and leaves out re-cinq/the-expert-api, whose store holds no docs", async () => {
    const layer = linkedReposHolding(async (repo) =>
      repo === "re-cinq/HALEngine" ? ["docs"] : [],
    );

    const arm = await utopiaArmOf(layer, "re-cinq/the-expert-ui", {
      linkedRepos,
    });

    expect(arm?.linked).toEqual([{ repo: "re-cinq/HALEngine" }]);
  });

  it("leaves out re-cinq/the-expert-api when its settings cannot be read, instead of failing the arm", async () => {
    const layer = linkedReposHolding(async (repo) =>
      repo === "re-cinq/HALEngine"
        ? ["docs"]
        : Promise.reject(new Error("connection terminated")),
    );

    const arm = await utopiaArmOf(layer, "re-cinq/the-expert-ui", {
      linkedRepos,
    });

    expect(arm?.linked).toEqual([{ repo: "re-cinq/HALEngine" }]);
  });

  it("answers no linked repo when no linkedRepos are given", async () => {
    const layer = linkedReposHolding(async () => ["docs"]);

    const arm = await utopiaArmOf(layer, "re-cinq/the-expert-ui");

    expect(arm?.linked).toEqual([]);
  });
});

describe("utopiaSectionReader history (FR13.11)", () => {
  const HISTORY = "a1a1a1a1-git-history";
  const FOOTER = "libs/shared/src/domain/pr-body.ts";
  const touching = [
    "# Footer: add the Refs line (#2511)",
    "",
    "- **Commit:** c7 in re-cinq/lore",
    "- **Pull request:** https://github.com/re-cinq/lore/pull/2511",
    "- **Issues:** closes https://github.com/re-cinq/lore/issues/2500",
    `- **Files changed:** ${FOOTER}`,
  ].join("\n");
  const plainTouching = [
    "Commit c6 in re-cinq/lore",
    `Files changed: ${FOOTER}`,
    "",
    "Footer: first draft (#2510)",
  ].join("\n");
  const elsewhere = [
    "Commit c8 in re-cinq/lore",
    "Files changed: apps/web-ui/src/app/page.tsx",
    "",
    "Tidy the page, mentions prFooter in passing (#2512)",
  ].join("\n");
  const asked: string[] = [];
  const reads: UtopiaReads = {
    documentsByExternalIds: async () => null,
    search: async (_kbId, q): Promise<SearchPage> => {
      asked.push(q);

      return {
        hits: [
          hit("commit:c7", touching, 0.03, { sourceId: HISTORY }),
          hit("commit:c8", elsewhere, 0.029, { sourceId: HISTORY }),
          hit("commit:c6", plainTouching, 0.028, { sourceId: HISTORY }),
          hit(`doc:${SPEC}`, specFirst, 0.03),
        ],
        hasMore: false,
        vectorUsed: true,
      };
    },
    documentByExternalId: async () => null,
  };
  const read = (ticket: string, historySourceId?: string) =>
    utopiaSectionReader(
      utopiaArmOver({
        reads,
        kbId: "kb-1",
        docsSourceId: DOCS,
        historySourceId,
      }),
      ticket,
    )({ header: "Recent Changes", source: "history", priority: 3 });

  it("fills history with commit c7, whose markdown lists pr-body.ts, and commit c6, whose older plain text names it, and leaves out c8, which only mentions prFooter, for a ticket naming pr-body.ts", async () => {
    const history = await read(`Edit \`${FOOTER}\``, HISTORY);

    expect({
      paths: history.sources.map(({ source_path }) => source_path),
      text: history.sources[0]?.text,
    }).toEqual({ paths: ["commit:c7", "commit:c6"], text: touching });
  });

  it("reads commit c9 whole from its stored document when its hit is only the chunk listing pr-body.ts", async () => {
    const whole = [
      "# Footer: name the task (#2513)",
      "",
      "- **Pull request:** https://github.com/re-cinq/lore/pull/2513",
      `- **Files changed:** ${FOOTER}`,
    ].join("\n");
    const chunkReads: UtopiaReads = {
      documentsByExternalIds: async () => null,
      search: async () => ({
        hits: [
          hit("commit:c9", `- **Files changed:** ${FOOTER}`, 0.03, {
            sourceId: HISTORY,
          }),
        ],
        hasMore: false,
        vectorUsed: true,
      }),
      documentByExternalId: async (_kbId, sourceId, externalId) =>
        sourceId === HISTORY
          ? {
              id: "d9",
              externalId,
              filename: "commit-c9",
              status: "ready",
              docTime: null,
              version: 1,
              content: whole,
            }
          : null,
    };
    const history = await utopiaSectionReader(
      utopiaArmOver({
        reads: chunkReads,
        kbId: "kb-1",
        docsSourceId: DOCS,
        historySourceId: HISTORY,
      }),
      `Edit \`${FOOTER}\``,
    )({ header: "Recent Changes", source: "history", priority: 3 });

    expect(history.sources.map(({ text }) => text)).toEqual([whole]);
  });

  it("answers empty and asks Utopia nothing for a ticket that names no file", async () => {
    asked.length = 0;

    expect({
      history: await read("Make the digest shorter.", HISTORY),
      asked,
    }).toEqual({ history: { sources: [], status: "empty" }, asked: [] });
  });

  it("answers disabled when the repo has no git-history source", async () => {
    expect(await read(`Edit \`${FOOTER}\``)).toEqual({
      sources: [],
      status: "disabled",
    });
  });
});

describe("utopiaSectionReader cross_repo", () => {
  const HAL = "re-cinq/HALEngine";
  const EXPERT_API = "re-cinq/the-expert-api";
  const EXPERT_API_KB = "kb-expert-api";
  const EXPERT_API_DOCS = "7c6d5e4f-3a2b-4c1d-9e8f-0a1b2c3d4e5f";
  const LINKED_DOCS = "5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d";
  const LINKED_KB = "kb-hal-engine";
  const twoLinked = {
    [HAL]: { kbId: LINKED_KB, docsSourceId: LINKED_DOCS },
    [EXPERT_API]: { kbId: EXPERT_API_KB, docsSourceId: EXPERT_API_DOCS },
  };
  const specHits = (prefix: string, sourceId: string, count: number) =>
    Array.from({ length: count }, (_, index) =>
      hit(
        `doc:specs/${prefix}${index + 1}/spec.md`,
        `${prefix} document ${index + 1}`,
        0.04 - index * 0.005,
        { sourceId },
      ),
    );
  const readsAnswering = (
    hitsOf: (kbId: string) => SearchHit[],
    searched: string[] = [],
  ): UtopiaReads => ({
    documentsByExternalIds: async () => null,
    documentByExternalId: async () => null,
    search: async (kbId): Promise<SearchPage> => {
      searched.push(kbId);

      return { hits: hitsOf(kbId), hasMore: false, vectorUsed: true };
    },
  });
  const crossRepoOf = (
    reads: UtopiaReads,
    linked: Record<string, { kbId: string; docsSourceId: string }>,
    linkedBases: { kbId: string; name: string }[] = [],
  ) =>
    utopiaSectionReader(
      utopiaArmOver({
        reads,
        kbId: "kb",
        docsSourceId: DOCS,
        linked,
        linkedBases,
      }),
      "hal engine",
    )({ source: "cross_repo" } as Parameters<
      ReturnType<typeof utopiaSectionReader>
    >[0]);

  const HAL_SPEC = "specs/hal-engine-architecture/spec.md";

  it("fills cross_repo for re-cinq/the-expert-ui with specs/hal-engine-architecture/spec.md of the linked re-cinq/HALEngine, tagged with that repo", async () => {
    const reads: UtopiaReads = {
      documentsByExternalIds: async () => null,
      documentByExternalId: async () => null,
      search: async (kbId): Promise<SearchPage> => ({
        hits:
          kbId === LINKED_KB
            ? [
                hit(
                  `doc:${HAL_SPEC}`,
                  "The HAL engine answers every request.",
                  0.03,
                  { sourceId: LINKED_DOCS },
                ),
              ]
            : [],
        hasMore: false,
        vectorUsed: true,
      }),
    };
    const crossRepo = await utopiaSectionReader(
      utopiaArmOver({
        reads,
        kbId: "kb",
        docsSourceId: DOCS,
        linked: {
          "re-cinq/HALEngine": { kbId: LINKED_KB, docsSourceId: LINKED_DOCS },
        },
      }),
      "hal engine",
    )({ source: "cross_repo" } as Parameters<
      ReturnType<typeof utopiaSectionReader>
    >[0]);

    expect(crossRepo).toMatchObject({
      status: "ok",
      sources: [
        {
          source_path: HAL_SPEC,
          content_type: "spec",
          repo: "re-cinq/HALEngine",
        },
      ],
    });
  });

  it("interleaves re-cinq/HALEngine and re-cinq/the-expert-api by rank and keeps five of their eight documents", async () => {
    const reads = readsAnswering((kbId) =>
      kbId === LINKED_KB
        ? specHits("hal", LINKED_DOCS, 4)
        : specHits("api", EXPERT_API_DOCS, 4),
    );
    const crossRepo = await crossRepoOf(reads, twoLinked);

    expect(
      crossRepo.sources.map(({ repo, source_path }) => ({ repo, source_path })),
    ).toEqual([
      { repo: HAL, source_path: "specs/hal1/spec.md" },
      { repo: EXPERT_API, source_path: "specs/api1/spec.md" },
      { repo: HAL, source_path: "specs/hal2/spec.md" },
      { repo: EXPERT_API, source_path: "specs/api2/spec.md" },
      { repo: HAL, source_path: "specs/hal3/spec.md" },
    ]);
  });

  it("answers disabled and asks Utopia no search when no repo is linked", async () => {
    const searched: string[] = [];
    const crossRepo = await crossRepoOf(
      readsAnswering(() => [], searched),
      {},
    );

    expect({ crossRepo, searched }).toEqual({
      crossRepo: { sources: [], status: "disabled" },
      searched: [],
    });
  });

  it("answers empty when the search of re-cinq/HALEngine holds no doc: document", async () => {
    const crossRepo = await crossRepoOf(
      readsAnswering(() => []),
      {
        [HAL]: { kbId: LINKED_KB, docsSourceId: LINKED_DOCS },
      },
    );

    expect(crossRepo).toEqual({ sources: [], status: "empty" });
  });

  it("searches only the knowledge base of re-cinq/HALEngine, never the asking repo's", async () => {
    const searched: string[] = [];

    await crossRepoOf(
      readsAnswering(() => [], searched),
      {
        [HAL]: { kbId: LINKED_KB, docsSourceId: LINKED_DOCS },
      },
    );

    expect(searched).toEqual([LINKED_KB]);
  });

  it("rejects cross_repo when the search of re-cinq/HALEngine fails, instead of reading it as empty", async () => {
    const down: UtopiaReads = {
      ...readsAnswering(() => []),
      search: async () => Promise.reject(new Error("utopia answered 503")),
    };

    await expect(
      crossRepoOf(down, {
        [HAL]: { kbId: LINKED_KB, docsSourceId: LINKED_DOCS },
      }),
    ).rejects.toThrow(new Error("utopia answered 503"));
  });

  const TEAM_DOCS_KB = "kb-team-docs";
  const teamDocs = [{ kbId: TEAM_DOCS_KB, name: "Team docs" }];
  const baseHits = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      hit(
        `doc:handbook/page${index + 1}.md`,
        `handbook page ${index + 1}`,
        0.04 - index * 0.005,
        { sourceId: "team-source" },
      ),
    );

  it("fills cross_repo with the passages of the linked base Team docs, tagged Team docs, when no repo is linked", async () => {
    const crossRepo = await crossRepoOf(
      readsAnswering((kbId) =>
        kbId === TEAM_DOCS_KB
          ? [hit("doc:handbook/onboarding.md", "Ask the buddy first.", 0.03)]
          : [],
      ),
      {},
      teamDocs,
    );

    expect(crossRepo).toMatchObject({
      status: "ok",
      sources: [
        {
          text: "Ask the buddy first.",
          content_type: "doc",
          repo: "Team docs",
        },
      ],
    });
  });

  it("keeps one passage per external id of kb-team-docs when two hits share one", async () => {
    const crossRepo = await crossRepoOf(
      readsAnswering(() => [
        hit("doc:handbook/onboarding.md", "first passage", 0.04, { seq: 0 }),
        hit("doc:handbook/onboarding.md", "second passage", 0.03, { seq: 1 }),
      ]),
      {},
      teamDocs,
    );

    expect(crossRepo.sources.map(({ text }) => text)).toEqual([
      "first passage",
    ]);
  });

  it("interleaves re-cinq/HALEngine and Team docs by rank and keeps five", async () => {
    const crossRepo = await crossRepoOf(
      readsAnswering((kbId) =>
        kbId === TEAM_DOCS_KB ? baseHits(4) : specHits("hal", LINKED_DOCS, 4),
      ),
      { [HAL]: { kbId: LINKED_KB, docsSourceId: LINKED_DOCS } },
      teamDocs,
    );

    expect(crossRepo.sources.map(({ repo, text }) => ({ repo, text }))).toEqual(
      [
        { repo: HAL, text: "hal document 1" },
        { repo: "Team docs", text: "handbook page 1" },
        { repo: HAL, text: "hal document 2" },
        { repo: "Team docs", text: "handbook page 2" },
        { repo: HAL, text: "hal document 3" },
      ],
    );
  });

  it("answers from re-cinq/HALEngine alone when the search of kb-team-docs fails", async () => {
    const reads: UtopiaReads = {
      ...readsAnswering(() => []),
      search: async (kbId): Promise<SearchPage> =>
        kbId === TEAM_DOCS_KB
          ? Promise.reject(new Error("utopia answered 503"))
          : {
              hits: specHits("hal", LINKED_DOCS, 1),
              hasMore: false,
              vectorUsed: true,
            },
    };
    const crossRepo = await crossRepoOf(
      reads,
      { [HAL]: { kbId: LINKED_KB, docsSourceId: LINKED_DOCS } },
      teamDocs,
    );

    expect(crossRepo).toMatchObject({
      status: "ok",
      sources: [{ repo: HAL, text: "hal document 1" }],
    });
  });

  it("answers disabled and searches nothing when neither a repo nor a base is linked", async () => {
    const searched: string[] = [];
    const crossRepo = await crossRepoOf(
      readsAnswering(() => [], searched),
      {},
      [],
    );

    expect({ crossRepo, searched }).toEqual({
      crossRepo: { sources: [], status: "disabled" },
      searched: [],
    });
  });
});
