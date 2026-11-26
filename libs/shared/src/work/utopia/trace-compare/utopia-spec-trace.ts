// A spec's statements read from Utopia through the graph reads alone: the base's Statement instances, those lacking `validated_by`, and each statement's `validated_by` and `violated_by` tests from its entity detail.

import {
  ontologyTypeOf,
  type EntityFact,
  type EntityInstance,
  type OntologyType,
} from "../../../domain/utopia/read-shapes.js";
import { isStatementOf } from "../../../domain/utopia/names.js";
import {
  statementOrdinalOf,
  testKeyOfEntity,
  type SpecTrace,
  type StatementTrace,
} from "../../../domain/utopia/trace-compare.js";
import { enforceTrue } from "../../../lib/enforce.js";
import type { UtopiaGraphReads } from "../../../outbound/utopia/utopia-graph-reads.js";

/** Every Statement of the base, and those with no `validated_by` out of them, each listed once for a run over many specs. Utopia matches `missing_predicate` to a relation by its exact key and otherwise filters on the phrase alone, so the list is kept only when Utopia echoes the base's `validated_by` relation. */
export interface StatementIndex {
  all: EntityInstance[];
  untested: EntityInstance[];
}

export interface SpecScope {
  kbId: string;
  repo: string;
  path: string;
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

/** The spec's statements by the ordinal each entity carries as an attribute, and the untested ones among them; an entity of the spec with no live ordinal is no statement of it any more. */
export async function utopiaSpecTrace(
  reads: UtopiaGraphReads,
  scope: SpecScope,
  index: StatementIndex,
): Promise<SpecTrace> {
  const ofSpec = index.all.filter((instance) =>
    isStatementOf(scope.repo, scope.path, instance.name),
  );
  const traced = await tracedStatements(reads, scope, ofSpec);
  const ordinalOf = new Map(traced.map((s) => [s.id, s.ordinal]));

  return {
    statements: traced.map(({ id: _id, ...statement }) => statement),
    untested: index.untested.flatMap((s) => ordinalOf.get(s.id) ?? []),
  };
}

type TracedStatement = StatementTrace & { id: string };

/** Each entity's detail, a batch at a time; an entity with no live ordinal is left out. */
async function tracedStatements(
  reads: UtopiaGraphReads,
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
  reads: UtopiaGraphReads,
  scope: SpecScope,
  statement: EntityInstance,
): Promise<TracedStatement | null> {
  const facts =
    (await reads.entityDetail(scope.kbId, statement.id))?.facts ?? [];
  const ordinal = statementOrdinalOf(facts);
  const testsBy = (predicate: string) => testsOf(scope.repo, facts, predicate);

  return ordinal === null
    ? null
    : {
        id: statement.id,
        ordinal,
        tests: testsBy("validated_by"),
        violated: testsBy("violated_by").length > 0,
      };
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
