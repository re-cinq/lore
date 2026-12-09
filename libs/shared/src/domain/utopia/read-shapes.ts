// What Utopia answers when Lore reads its mirror back: a scored search page, and a pushed document by its external id. The shapes are Utopia v0.1.0-re.7's: `ScoredChunk` (retrieval.rs) flattening `SourcedChunk` and `ChunkView` (utopia-core models.rs) on `POST /kbs/{id}/search`, and the `by_external_id` answer of documents_routes.rs; the fixtures beside this module copy them.

import { z } from "zod";

const scoredChunkSchema = z.object({
  id: z.string(),
  document_id: z.string(),
  seq: z.number(),
  text: z.string(),
  filename: z.string(),
  source_id: z.string().nullable(),
  external_id: z.string().nullable(),
  score: z.number(),
  bm25_rank: z.number().nullable(),
  vector_rank: z.number().nullable(),
});

const searchPageSchema = z.object({
  results: z.array(scoredChunkSchema),
  has_more: z.boolean(),
  vector_used: z.boolean(),
});

export interface SearchHit {
  chunkId: string;
  documentId: string;
  seq: number;
  text: string;
  filename: string;
  /** Null on a chunk of an uploaded file; a pushed source names itself. */
  sourceId: string | null;
  /** The id Lore pushed the item under, such as `stmt:specs/utopia-graph-mirror/spec.md#0003.2`; null when no push made it. */
  externalId: string | null;
  score: number;
  /** 1-based; null when the keyword arm missed the chunk. */
  bm25Rank: number | null;
  /** 1-based; null when the vector arm missed the chunk or did not run. */
  vectorRank: number | null;
}

export interface SearchPage {
  hits: SearchHit[];
  hasMore: boolean;
  /** False when Utopia answered from keywords alone. */
  vectorUsed: boolean;
}

export function parseSearchPage(json: unknown): SearchPage {
  const page = searchPageSchema.parse(json);

  return {
    hits: page.results.map((hit) => ({
      chunkId: hit.id,
      documentId: hit.document_id,
      seq: hit.seq,
      text: hit.text,
      filename: hit.filename,
      sourceId: hit.source_id,
      externalId: hit.external_id,
      score: hit.score,
      bm25Rank: hit.bm25_rank,
      vectorRank: hit.vector_rank,
    })),
    hasMore: page.has_more,
    vectorUsed: page.vector_used,
  };
}

const storedDocumentSchema = z.object({
  id: z.string(),
  external_id: z.string(),
  filename: z.string(),
  status: z.string(),
  doc_time: z.string().nullable(),
  version: z.number(),
  content: z.string(),
});

export interface StoredDocument {
  id: string;
  externalId: string;
  filename: string;
  status: string;
  docTime: string | null;
  version: number;
  /** The newest version as pushed: a statements item is its JSON body. */
  content: string;
}

export function parseStoredDocument(json: unknown): StoredDocument {
  const document = storedDocumentSchema.parse(json);

  return {
    id: document.id,
    externalId: document.external_id,
    filename: document.filename,
    status: document.status,
    docTime: document.doc_time,
    version: document.version,
    content: document.content,
  };
}

// The answer of `POST /kbs/{id}/sources/{source}/documents/by-external-ids`: the live documents of the ids asked, and the ids the base holds no live document under. Only the id and the content are read.

const storedBatchSchema = z.object({
  documents: z.array(
    z.object({ external_id: z.string(), content: z.string() }),
  ),
  missing: z.array(z.string()),
});

/** One live document of a batch read: the id Lore pushed it under and its newest content. */
export interface StoredContent {
  externalId: string;
  content: string;
}

export function parseStoredBatch(json: unknown): StoredContent[] {
  const { documents } = storedBatchSchema.parse(json);

  return documents.map(({ external_id, content }) => ({
    externalId: external_id,
    content,
  }));
}

const DOC_ID = /^doc:(.+)$/;

/** The file a `doc:<path>` external id Lore pushed names; null for any other id. */
export function docPathOf(externalId: string): string | null {
  return DOC_ID.exec(externalId)?.[1] ?? null;
}

// The graph reads of Utopia v0.1.0-re.37: `GET /kbs/{id}/ontology` (ontology_routes.rs), `GET /kbs/{id}/entities` and `/entities/{entity_id}` and `/graph/neighborhood` (graph_routes.rs, `GraphNode`, `EntityFact`, `GraphEdge` of utopia-core models.rs), and the instance list of one type with its optional `missing` echo.

const ontologyTypeSchema = z
  .object({ id: z.string(), key: z.string(), label: z.string() })
  .transform(({ id, key, label }) => ({ id, key, label }));

const ontologySchema = z
  .object({
    entity_types: z.array(ontologyTypeSchema),
    relation_types: z.array(ontologyTypeSchema),
  })
  .transform((ontology) => ({
    entityTypes: ontology.entity_types,
    relationTypes: ontology.relation_types,
  }));

export type OntologyType = z.output<typeof ontologyTypeSchema>;

export type Ontology = z.output<typeof ontologySchema>;

export function parseOntology(json: unknown): Ontology {
  return ontologySchema.parse(json);
}

/** The type a class or relation name resolves to, by its key or its label, ignoring case: Lore pushes the label (`CodeDefinition`), Utopia keys it in snake case (`code_definition`). */
export function ontologyTypeOf(
  types: OntologyType[],
  name: string,
): OntologyType | null {
  const wanted = name.toLowerCase();

  return (
    types.find((type) =>
      [type.key, type.label].some((given) => given.toLowerCase() === wanted),
    ) ?? null
  );
}

const entityNodeSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    type_key: z.string().nullable(),
    type_label: z.string().nullable(),
    degree: z.number(),
  })
  .transform((node) => ({
    id: node.id,
    name: node.name,
    typeKey: node.type_key,
    typeLabel: node.type_label,
    degree: node.degree,
  }));

export type EntityNode = z.output<typeof entityNodeSchema>;

const entityMatchesSchema = z.object({
  entities: z.array(entityNodeSchema),
  total: z.number(),
});

export type EntityMatches = z.output<typeof entityMatchesSchema>;

export function parseEntityMatches(json: unknown): EntityMatches {
  return entityMatchesSchema.parse(json);
}

/** A typed qualifier names its ontology key, a statement qualifier the role word the push gave it; either holds a value or an entity. */
const qualifierSchema = z
  .object({
    key: z.string().optional(),
    role: z.string().optional(),
    value: z.unknown().nullable().optional(),
    entity_name: z.string().nullable().optional(),
  })
  .transform((qualifier) => ({
    key: qualifier.key ?? qualifier.role ?? "",
    value: qualifier.value ?? null,
    entityName: qualifier.entity_name ?? null,
  }));

export type FactQualifier = z.output<typeof qualifierSchema>;

const qualifierLists = {
  qualifiers: z.array(qualifierSchema).default([]),
  statement_qualifiers: z.array(qualifierSchema).default([]),
};

const entityFactSchema = z
  .object({
    id: z.string(),
    direction: z.enum(["out", "in"]),
    predicate_key: z.string().nullable(),
    other_id: z.string().nullable(),
    other_name: z.string().nullable(),
    other_type: z.string().nullable(),
    object_value: z.unknown().nullable(),
    recorded_at: z.string(),
    document_ids: z.array(z.string()),
    ...qualifierLists,
  })
  .transform((fact) => ({
    id: fact.id,
    direction: fact.direction,
    predicate: fact.predicate_key,
    otherId: fact.other_id,
    otherName: fact.other_name,
    otherType: fact.other_type,
    value: fact.object_value ?? null,
    recordedAt: fact.recorded_at,
    documentIds: fact.document_ids,
    qualifiers: [...fact.qualifiers, ...fact.statement_qualifiers],
  }));

export type EntityFact = z.output<typeof entityFactSchema>;

/** An attribute's value as text: Utopia answers `object_value` as `{ "value": "155" }`, a bare string or number read as it is; null for anything else. */
export function attributeTextOf(value: unknown): string | null {
  const inner =
    typeof value === "object" && value !== null && "value" in value
      ? (value as { value: unknown }).value
      : value;

  return typeof inner === "string" || typeof inner === "number"
    ? String(inner)
    : null;
}

const entityDetailSchema = z.object({
  entity: entityNodeSchema,
  facts: z.array(entityFactSchema),
});

export type EntityDetail = z.output<typeof entityDetailSchema>;

/** Every live asserted fact of the entity in both directions; what the reasoner derived stays out. */
export function parseEntityDetail(json: unknown): EntityDetail {
  return entityDetailSchema.parse(json);
}

const instanceSchema = z
  .object({ id: z.string(), name: z.string(), fact_count: z.number() })
  .transform(({ id, name, fact_count }) => ({
    id,
    name,
    factCount: fact_count,
  }));

export type EntityInstance = z.output<typeof instanceSchema>;

const instancePageSchema = z
  .object({
    entities: z.array(instanceSchema),
    total: z.number(),
    missing: z
      .object({
        relation_type_id: z.string().nullable(),
        phrases: z.array(z.string()),
      })
      .optional(),
  })
  .transform((page) => ({
    entities: page.entities,
    total: page.total,
    missing: page.missing
      ? {
          relationTypeId: page.missing.relation_type_id,
          phrases: page.missing.phrases,
        }
      : null,
  }));

export type InstancePage = z.output<typeof instancePageSchema>;

export function parseInstancePage(json: unknown): InstancePage {
  return instancePageSchema.parse(json);
}

const graphEdgeSchema = z
  .object({
    id: z.string(),
    source: z.string(),
    target: z.string(),
    predicate: z.string().nullable(),
    derived: z.boolean(),
    ...qualifierLists,
  })
  .transform((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    predicate: edge.predicate,
    derived: edge.derived,
    qualifiers: [...edge.qualifiers, ...edge.statement_qualifiers],
  }));

export type NeighbourEdge = z.output<typeof graphEdgeSchema>;

const neighbourhoodSchema = z.object({
  nodes: z.array(entityNodeSchema),
  edges: z.array(graphEdgeSchema),
});

export type Neighbourhood = z.output<typeof neighbourhoodSchema>;

export function parseNeighbourhood(json: unknown): Neighbourhood {
  return neighbourhoodSchema.parse(json);
}

const neighbourRowsSchema = z
  .object({
    neighbours: z.array(
      z.object({
        entity_id: z.string(),
        id: z.string(),
        name: z.string().nullable(),
      }),
    ),
  })
  .transform(({ neighbours }) =>
    neighbours.map((row) => ({
      entityId: row.entity_id,
      id: row.id,
      name: row.name ?? "",
    })),
  );

export type NeighbourRow = z.output<typeof neighbourRowsSchema>[number];

/** The entities on the other side of the asked entities' facts with one predicate in one direction, a row per asked entity and other entity; an asked entity with no such fact has no row. */
export function parseNeighbourRows(json: unknown): NeighbourRow[] {
  return neighbourRowsSchema.parse(json);
}
