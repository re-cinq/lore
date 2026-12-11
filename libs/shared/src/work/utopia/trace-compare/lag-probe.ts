// How long after a push a new statement shows in Utopia's graph reads: a throwaway statements source gets one probe item, its statement is polled by exact name and then in its entity detail until the `validated_by` fact is there, and the item is tombstoned and cleaned up before the source is deleted, since deleting a source alone leaves its documents in the base.

import { attributeTextOf } from "../../../domain/utopia/read-shapes.js";
import {
  attribute,
  tombstone,
  type PushItem,
  type StatementItem,
} from "../../../domain/utopia/statements.js";
import type {
  PushOutcome,
  UtopiaSession,
  UtopiaSource,
} from "../../../outbound/utopia/utopia-client.js";
import type { UtopiaGraphReads } from "../../../outbound/utopia/utopia-graph-reads.js";

export interface LagProbeDeps {
  session: Pick<
    UtopiaSession,
    "createStatementsSource" | "cleanupMissing" | "deleteSource"
  >;
  push: (source: UtopiaSource, item: PushItem) => Promise<PushOutcome>;
  reads: UtopiaGraphReads;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export interface LagProbeOptions {
  kbId: string;
  /** Makes the probe's source and names unique to this run, such as `20261123T1530Z`. */
  stamp: string;
  pollMs: number;
  timeoutMs: number;
}

export interface LagMeasure {
  statement: string;
  /** Milliseconds from the push until the statement was found by exact name; null when it never was. */
  byNameMs: number | null;
  /** Milliseconds from the push until its entity detail held the `validated_by` fact; null on a timeout. */
  inDetailMs: number | null;
}

export function probeNames(stamp: string): { statement: string; test: string } {
  return {
    statement: `lore-lag-probe:${stamp}#s0001`,
    test: `lore-lag-probe:${stamp}::probe`,
  };
}

export function probeItem(stamp: string): StatementItem {
  const { statement, test } = probeNames(stamp);

  return {
    externalId: `stmt:lore-lag-probe/${stamp}#0001`,
    e: [
      [statement, "Statement", true],
      [test, "Test", true],
    ],
    s: [[null, statement, "validated_by", test, null, {}, null, null]],
  };
}

export async function probeLag(
  deps: LagProbeDeps,
  options: LagProbeOptions,
): Promise<LagMeasure> {
  const source = await deps.session.createStatementsSource(
    options.kbId,
    `lore-lag-probe-${options.stamp}`,
    { names: "identity" },
  );

  try {
    const started = deps.now();

    await deps.push(source, probeItem(options.stamp));

    return await pollUntilShown(deps, options, started);
  } finally {
    await removeProbe(deps, options, source);
  }
}

/** Tombstones the probe item and cleans it up, which closes its facts, then deletes the source; a failure names the source left behind. */
async function removeProbe(
  deps: LagProbeDeps,
  options: LagProbeOptions,
  source: UtopiaSource,
): Promise<void> {
  try {
    await deps.push(source, tombstone(probeItem(options.stamp).externalId));
    await deps.session.cleanupMissing(options.kbId, source.id);
    await deps.session.deleteSource(options.kbId, source.id);
  } catch (failure) {
    throw new Error(
      `lag probe source lore-lag-probe-${options.stamp} (${source.id}) was not removed from base ${options.kbId}`,
      { cause: failure },
    );
  }
}

async function pollUntilShown(
  deps: LagProbeDeps,
  options: LagProbeOptions,
  started: number,
): Promise<LagMeasure> {
  const { statement } = probeNames(options.stamp);
  let byNameMs: number | null = null;

  while (deps.now() - started <= options.timeoutMs) {
    const shown = await shownIn(deps.reads, options.kbId, statement);

    byNameMs ??= shown.byName ? deps.now() - started : null;

    if (shown.inDetail) {
      return { statement, byNameMs, inDetailMs: deps.now() - started };
    }
    await deps.sleep(options.pollMs);
  }

  return { statement, byNameMs, inDetailMs: null };
}

async function shownIn(
  reads: UtopiaGraphReads,
  kbId: string,
  statement: string,
): Promise<{ byName: boolean; inDetail: boolean }> {
  const entity = (await reads.entitiesByName(kbId, statement)).at(0);

  if (!entity) {
    return { byName: false, inDetail: false };
  }
  const detail = await reads.entityDetail(kbId, entity.id);

  return {
    byName: true,
    inDetail: (detail?.facts ?? []).some(
      (fact) => fact.predicate === "validated_by",
    ),
  };
}

/** The one item a repo's standing probe keeps in its `test-coverage` source: pushed again with a new stamp for each probe, so the base gains no document and no entity per probe. */
export const STANDING_PROBE_ITEM_ID = "stmt:lore-lag-probe#0001";

/** The standing probe's one entity, named for the repo as every mirrored name is. */
export function standingProbeName(repo: string): string {
  return `lore-lag-probe:${repo}#s0001`;
}

/** The standing probe's statement stating `stamp`, a value no earlier probe of the repo stated. */
export function standingProbeItem(repo: string, stamp: string): StatementItem {
  const statement = standingProbeName(repo);

  return {
    externalId: STANDING_PROBE_ITEM_ID,
    e: [[statement, "Statement", true]],
    s: [attribute(statement, "probed_at", stamp)],
  };
}

/** Whether the graph reads the trace adapter uses, the entity by its exact name and then its detail, show the stamp among the probe statement's facts; the fact is matched by its value, since Utopia keys a phrase it has not bound yet under no predicate. */
export async function standingProbeShown(
  reads: Pick<UtopiaGraphReads, "entitiesByName" | "entityDetail">,
  kbId: string,
  probe: { repo: string; stamp: string },
): Promise<boolean> {
  const entities = await reads.entitiesByName(
    kbId,
    standingProbeName(probe.repo),
  );

  for (const entity of entities) {
    const detail = await reads.entityDetail(kbId, entity.id);
    const facts = detail?.facts ?? [];

    if (facts.some((fact) => attributeTextOf(fact.value) === probe.stamp)) {
      return true;
    }
  }

  return false;
}
