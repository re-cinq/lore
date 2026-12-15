import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  Embeddings,
  FakeEmbeddingProvider,
  resetEmbeddingHealth,
} from "@re-cinq/lore-shared";
import type {
  KnowledgeHit,
  KnowledgeLayer,
} from "@re-cinq/lore-shared/project/knowledge/knowledge-port.js";
import { loadDefaultTemplates, assembleContext } from "./context-assembly.js";

beforeAll(() => {
  Embeddings.setInstance(new FakeEmbeddingProvider(() => null));
  resetEmbeddingHealth();
  loadDefaultTemplates();
});

afterAll(() => {
  Embeddings.reset();
  resetEmbeddingHealth();
});

describe("assembleContext default template facts section", () => {
  it("includes Relevant Facts from Lore without returning status error", async () => {
    const assembled = await assembleContext(
      lorePoolWithFacts(),
      "deploy rule facts",
      {
        templateName: "default",
        backend: "lore",
        repo: "o/r",
        debug: true,
      },
    );
    const factsTrace = assembled.trace?.sections.find(
      (section) => section.source === "facts",
    );

    expect({
      traceStatus: factsTrace?.status,
      traceIncluded: factsTrace?.included,
      sectionHeaders: assembled.sections
        .map((section) => section.header)
        .includes("Relevant Facts"),
      hasFactsTag: assembled.text.includes(
        '<section name="Relevant Facts" source="facts"',
      ),
      hasFactText: assembled.text.includes(
        "**deploy-rule** (fact) [high]: Facts require an explicit source",
      ),
    }).toEqual({
      traceStatus: "ok",
      traceIncluded: true,
      sectionHeaders: true,
      hasFactsTag: true,
      hasFactText: true,
    });
  });

  it("reads Agent Memory from the knowledge layer's memory search under backend utopia, and leaves Relevant Facts empty, since the layer keeps no facts", async () => {
    const emptyPool = {
      query: async () => ({ rows: [] }),
    } as unknown as Parameters<typeof assembleContext>[0];
    const memoryHit: KnowledgeHit = {
      kind: "memories",
      key: "memory:a1/deployNote",
      text: "deployNote\n\ndeploy with deployFact",
      score: 1,
      seq: 0,
    };
    const layer: KnowledgeLayer = {
      holds: async () => ["docs", "memories"],
      search: async (scope, _query, { kinds }) => ({
        status: "ok",
        store: "repo" in scope ? "kb-lore" : "kb-memory",
        hits: "repo" in scope && kinds.includes("memories") ? [memoryHit] : [],
        hasMore: false,
      }),
      fetch: async () => ({ status: "not_found" }),
      searchBase: async () => ({ status: "not_set_up" }),
    };
    const assembled = await assembleContext(
      emptyPool,
      "deploy with deployFact",
      {
        templateName: "default",
        backend: "utopia",
        repo: "o/r",
        debug: true,
        knowledge: layer,
      },
    );
    const statusOf = (source: string) =>
      assembled.trace?.sections.find((section) => section.source === source)
        ?.status;

    expect({
      memories: statusOf("memories"),
      facts: statusOf("facts"),
      hasMemoryText: assembled.text.includes(
        "**deployNote** (memory): deploy with deployFact",
      ),
    }).toEqual({ memories: "ok", facts: "empty", hasMemoryText: true });
  });

  it("puts o/r's own memory repoNote ahead of the org's orgNote under backend utopia, though the org's scored higher", async () => {
    const emptyPool = {
      query: async () => ({ rows: [] }),
    } as unknown as Parameters<typeof assembleContext>[0];
    const note = (key: string, score: number): KnowledgeHit => ({
      kind: "memories",
      key: `memory:a1/${key}`,
      text: `${key}\n\ndeploy with ${key}`,
      score,
      seq: 0,
    });
    const layer: KnowledgeLayer = {
      holds: async () => ["docs", "memories"],
      search: async (scope, _query, { kinds }) => ({
        status: "ok",
        store: "repo" in scope ? "kb-lore" : "kb-memory",
        hits: kinds.includes("memories")
          ? ["repo" in scope ? note("repoNote", 0.2) : note("orgNote", 0.9)]
          : [],
        hasMore: false,
      }),
      fetch: async () => ({ status: "not_found" }),
      searchBase: async () => ({ status: "not_set_up" }),
    };
    const { text } = await assembleContext(
      emptyPool,
      "deploy with repoNote or orgNote",
      {
        templateName: "default",
        backend: "utopia",
        repo: "o/r",
        knowledge: layer,
      },
    );

    expect({
      repoAt: text.indexOf("**repoNote**") >= 0,
      orgAt: text.indexOf("**orgNote**") >= 0,
      repoFirst: text.indexOf("**repoNote**") < text.indexOf("**orgNote**"),
    }).toEqual({ repoAt: true, orgAt: true, repoFirst: true });
  });

  it("dispatches repo, adrs, memories, facts, and graph section sources into assembled sections", async () => {
    const assembled = await assembleContext(
      lorePoolWithCoreSources(),
      "deploy service token",
      {
        templateName: "default",
        backend: "lore",
        repo: "o/r",
        debug: true,
      },
    );
    const wanted = ["repo", "adrs", "memories", "facts", "graph"];
    const statuses = Object.fromEntries(
      wanted.map((source) => {
        const entry = assembled.trace?.sections.find(
          (section) => section.source === source,
        );

        return [source, { status: entry?.status, included: entry?.included }];
      }),
    );

    expect({
      statuses,
      tags: wanted.filter((source) =>
        assembled.text.includes(`source="${source}"`),
      ),
      payloads: [
        assembled.text.includes("Follow deploy checklist"),
        assembled.text.includes("Use short-lived deploy tokens"),
        assembled.text.includes(
          "**deploy-mem** (memory): Deploy window is Tuesday",
        ),
        assembled.text.includes(
          "**deploy-fact** (fact) [high]: Tokens expire in 1h",
        ),
        assembled.text.includes("deploy (workflow) --uses--> token (secret)"),
      ],
    }).toEqual({
      statuses: {
        repo: { status: "ok", included: true },
        adrs: { status: "ok", included: true },
        memories: { status: "ok", included: true },
        facts: { status: "ok", included: true },
        graph: { status: "ok", included: true },
      },
      tags: ["repo", "adrs", "memories", "facts", "graph"],
      payloads: [true, true, true, true, true],
    });
  });
});

function lorePoolWithFacts() {
  const episodes = Array.from({ length: 10 }, (_, index) => ({
    id: `e${index + 1}`,
    key: `ep-${index + 1}`,
    value: `episode ${index + 1}`,
    agent_id: `a${Math.floor(index / 3) + 1}`,
    source: "episode",
    kw_rank: String(index + 1),
  }));
  const fact = {
    id: "f1",
    key: "deploy-rule",
    value: "Facts require an explicit source",
    agent_id: "a5",
    source: "fact",
    confidence: "high",
    kw_rank: "11",
  };

  return {
    query: async <T>(
      sql: string,
      params: unknown[] = [],
    ): Promise<{ rows: T[] }> => {
      if (/FROM memory\.facts f/.test(sql)) {
        const sources = params[3] as string[] | null | undefined;
        const rows = [
          ...episodes,
          { ...fact, kw_rank: sources ? "1" : "11" },
        ].filter((row) => !sources || sources.includes(row.source));

        return { rows: rows as T[] };
      }

      return { rows: [] };
    },
  } as unknown as Parameters<typeof assembleContext>[0];
}

function lorePoolWithCoreSources() {
  return {
    query: async <T>(
      sql: string,
      params: unknown[] = [],
    ): Promise<{ rows: T[] }> => ({
      rows: coreSourceRows(sql, params) as T[],
    }),
  } as unknown as Parameters<typeof assembleContext>[0];
}

function coreSourceRows(sql: string, params: unknown[]): unknown[] {
  if (sql.includes("org_shared.chunks")) {
    return chunkSourceRows(params.find(Array.isArray) as string[] | undefined);
  }

  if (/FROM memory\.memories m/.test(sql)) {
    return memorySourceRows();
  }

  if (/FROM memory\.facts f/.test(sql)) {
    return factSourceRows(params[3] as string[] | null | undefined);
  }

  return graphSourceRows(sql, params);
}

function chunkSourceRows(contentTypes: string[] | undefined): unknown[] {
  if (contentTypes?.includes("doc")) {
    return [
      {
        content: "Follow deploy checklist",
        file_path: "CLAUDE.md",
        content_type: "doc",
        score: 0.9,
      },
    ];
  }

  return contentTypes?.includes("adr")
    ? [
        {
          content: "Use short-lived deploy tokens",
          file_path: "adrs/ADR-001.md",
          content_type: "adr",
          score: 0.8,
        },
      ]
    : [];
}

function memorySourceRows(): unknown[] {
  return Array.from({ length: 12 }, (_, index) => ({
    id: `m${index + 1}`,
    key: index === 0 ? "deploy-mem" : `mem-${index + 1}`,
    value:
      index === 0 ? "Deploy window is Tuesday" : `memory note ${index + 1}`,
    agent_id: `a${Math.floor(index / 3) + 1}`,
    source: "memory",
    kw_rank: String(index + 1),
  }));
}

function factSourceRows(sources: string[] | null | undefined): unknown[] {
  const episodes = Array.from({ length: 10 }, (_, index) => ({
    id: `e${index + 1}`,
    key: `ep-${index + 1}`,
    value: `episode ${index + 1}`,
    agent_id: `b${Math.floor(index / 3) + 1}`,
    source: "episode",
    kw_rank: String(index + 1),
  }));
  const fact = {
    id: "f1",
    key: "deploy-fact",
    value: "Tokens expire in 1h",
    agent_id: "a5",
    source: "fact",
    confidence: "high",
    kw_rank: sources ? "1" : "11",
  };

  return [...episodes, fact].filter(
    (row) => !sources || sources.includes(row.source),
  );
}

function graphSourceRows(sql: string, params: unknown[]): unknown[] {
  if (!/FROM memory\.edges e/.test(sql) || params[0] !== "deploy") {
    return [];
  }

  return [
    {
      entity: "deploy",
      entity_type: "workflow",
      relation: "uses",
      related_entity: "token",
      related_type: "secret",
      direction: "outgoing",
      properties: {},
      valid_from: "2026-01-01T00:00:00Z",
    },
  ];
}
