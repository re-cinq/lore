// A spec's statements read from Utopia through the graph reads: the base's Statement instances, those lacking `validated_by`, and each statement's `validated_by` and `violated_by` tests from its entity detail, counted while its own `stmt:` item reads back live.

import {
  ontologyTypeOf,
  type EntityFact,
  type EntityInstance,
  type OntologyType,
} from "../../../domain/utopia/read-shapes.js";
import {
  isStatementOf,
  statementItemIdOf,
} from "../../../domain/utopia/names.js";
import {
  statedOrdinalOf,
  statementOrdinalOf,
  testKeyOfEntity,
  type SpecTrace,
  type StatementTrace,
} from "../../../domain/utopia/trace-compare.js";
import { enforceTrue } from "../../../lib/enforce.js";
import type { UtopiaGraphReads } from "../../../outbound/utopia/utopia-graph-reads.js";
import type { UtopiaReads } from "../../../outbound/utopia/utopia-reads.js";

/** The graph reads, and the read of a pushed item by its id that tells a live item from a tombstoned one. */
export type SpecTraceReads = UtopiaGraphReads &
  Pick<UtopiaReads, "documentByExternalId">;

/** Every Statement of the base, and those with no `validated_by` out of them, each listed once for a run over many specs. Utopia matches `missing_predicate` to a relation by its exact key and otherwise filters on the phrase alone, so the list is kept only when Utopia echoes the base's `validated_by` relation. */
export interface StatementIndex {
  all: EntityInstance[];
  untested: EntityInstance[];
}

export interface SpecScope {
  kbId: string;
  repo: string;
  path: string;
  /** The source the spec's `stmt:` items are pushed to, the repo's `test-coverage` source. */
  sourceId: string;
}

/** A spec's statements as Utopia holds them, and how many more of its Statement entities carry an ordinal that no live item of the source gives them: those of a deleted spec before the sweep, or all of them when the source is not the one the items are pushed to. */
export interface UtopiaSpecTrace extends SpecTrace {
  unstated: number;
}

const DETAIL_BATCH = 8;

export async function statementIndexOf(
  reads: UtopiaGraphReads,
  kbId: string,
): Promise<StatementIndex> {
  const { statement, validatedBy } = await traceTypesOf(reads, kbId);
  const [all, untested] = await Promise.all([
    reads.instancesOf(kbId, statement.id),
    reads.instancesOf(kbId, statement.id, { predicate: validatedBy.key }),
  ]);

  enforceTrue(
    untested.missing?.relationTypeId === validatedBy.id,
    Error,
    `base ${kbId} did not filter on its validated_by relation ${validatedBy.id}`,
  );

  return { all: all.entities, untested: untested.entities };
}

async function traceTypesOf(
  reads: UtopiaGraphReads,
  kbId: string,
): Promise<{ statement: OntologyType; validatedBy: OntologyType }> {
  const ontology = await reads.ontology(kbId);
  const statement = ontologyTypeOf(ontology.entityTypes, "Statement");
  const validatedBy = ontologyTypeOf(ontology.relationTypes, "validated_by");

  enforceTrue(statement, Error, `base ${kbId} declares no Statement class`);
  enforceTrue(
    validatedBy,
    Error,
    `base ${kbId} declares no validated_by relation`,
  );

  return { statement, validatedBy };
}

/** The spec's statements by the ordinal each entity carries as an attribute, and the untested ones among them; an entity of the spec with no ordinal from its own live item is no statement of it any more. */
export async function utopiaSpecTrace(
  reads: SpecTraceReads,
  scope: SpecScope,
  index: StatementIndex,
): Promise<UtopiaSpecTrace> {
  const ofSpec = index.all.filter((instance) =>
    isStatementOf(scope.repo, scope.path, instance.name),
  );
  const read = await tracedStatements(reads, scope, ofSpec);
  const traced = read.filter((statement) => statement.stated);
  const ordinalOf = new Map(traced.map((s) => [s.id, s.ordinal]));

  return {
    statements: traced.map(
      ({ id: _id, stated: _s, ...statement }) => statement,
    ),
    untested: index.untested.flatMap((s) => ordinalOf.get(s.id) ?? []),
    unstated: read.length - traced.length,
  };
}

type TracedStatement = StatementTrace & { id: string; stated: boolean };

/** Each entity's detail and its item, a batch at a time; an entity with no ordinal at all is left out, one whose ordinal no live item gives is marked unstated. */
async function tracedStatements(
  reads: SpecTraceReads,
  scope: SpecScope,
  ofSpec: EntityInstance[],
): Promise<TracedStatement[]> {
  const traced: TracedStatement[] = [];

  for (let start = 0; start < ofSpec.length; start += DETAIL_BATCH) {
    const batch = ofSpec.slice(start, start + DETAIL_BATCH);
    const read = await Promise.all(
      batch.map((s) => statementTrace(reads, scope, s)),
    );

    traced.push(...read.flatMap((statement) => statement ?? []));
  }

  return traced;
}

async function statementTrace(
  reads: SpecTraceReads,
  scope: SpecScope,
  statement: EntityInstance,
): Promise<TracedStatement | null> {
  const [facts, liveItem] = await Promise.all([
    factsOf(reads, scope.kbId, statement.id),
    liveItemOf(reads, scope, statement.name),
  ]);

  return tracedOf(scope.repo, statement.id, { facts, liveItem });
}

/** The statement its facts trace, stated while its own live item gives its ordinal; null when no fact gives one. */
function tracedOf(
  repo: string,
  id: string,
  { facts, liveItem }: { facts: EntityFact[]; liveItem: string | null },
): TracedStatement | null {
  const stated = statedOrdinalOf(facts, liveItem);
  const ordinal = stated ?? statementOrdinalOf(facts);
  const testsBy = (predicate: string) => testsOf(repo, facts, predicate);

  return ordinal === null
    ? null
    : {
        id,
        ordinal,
        tests: testsBy("validated_by"),
        violated: testsBy("violated_by").length > 0,
        stated: stated !== null,
      };
}

async function factsOf(
  reads: SpecTraceReads,
  kbId: string,
  entityId: string,
): Promise<EntityFact[]> {
  return (await reads.entityDetail(kbId, entityId))?.facts ?? [];
}

/** The id of the live document of the statement's own item; null when the item is tombstoned or was never pushed. */
async function liveItemOf(
  reads: SpecTraceReads,
  scope: SpecScope,
  name: string,
): Promise<string | null> {
  const itemId = statementItemIdOf(scope.path, name);
  const stored =
    itemId &&
    (await reads.documentByExternalId(scope.kbId, scope.sourceId, itemId));

  return stored ? stored.id : null;
}

function testsOf(
  repo: string,
  facts: EntityFact[],
  predicate: string,
): string[] {
  return facts.flatMap((fact) =>
    fact.direction === "out" && fact.predicate === predicate && fact.otherName
      ? [testKeyOfEntity(repo, fact.otherName)]
      : [],
  );
}
