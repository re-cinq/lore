// The way back binds again what the switch-over unbound: each phrase it recorded for a relation that does not stand bound to it now. A phrase someone bound to another relation meanwhile is left as it is and dropped from the record.

import type { UnboundPhrase } from "../../../outbound/utopia/edge-switch-ledger.js";
import type { EdgeRelation } from "./switch-moves.js";
import type { Bound, Held, Turn } from "./switch-port.js";

type Recorded = [EdgeRelation, UnboundPhrase][];

export async function bindRecorded(
  turn: Turn,
  relations: readonly EdgeRelation[],
): Promise<Held> {
  const missing = await unboundStill(turn, relations);
  const names = relations.join(", ");

  if (missing.length === 0) {
    return "go";
  }

  if (turn.decided.has(`bind ${names}`)) {
    return {
      waiting: `Utopia still lists ${missing.length} phrases of ${names} as unbound after this call decided them; ask again`,
    };
  }
  turn.decided.add(`bind ${names}`);

  return bound(turn, missing, names);
}

/** The phrases the job recorded as unbound that do not stand bound to their relation now. */
async function unboundStill(
  { deps, progress }: Turn,
  relations: readonly EdgeRelation[],
): Promise<Recorded> {
  const missing: Recorded = [];

  for (const relation of relations) {
    const now = new Set((await deps.base.bound(relation)).map(({ id }) => id));
    const recorded = progress.unbound[relation] ?? [];

    missing.push(
      ...recorded
        .filter(({ id }) => !now.has(id))
        .map((phrase): Recorded[number] => [relation, phrase]),
    );
  }

  return missing;
}

/** Binds each phrase in turn; the first one Utopia refuses because an edge set still holds its relation ends the call. */
async function bound(
  turn: Turn,
  missing: Recorded,
  names: string,
): Promise<Held> {
  const taken: Recorded = [];
  const { base } = turn.deps;

  for (const [relation, phrase] of missing) {
    const answer = await base.bind(relation, phrase);

    if (answer === "held") {
      return heldInSet(relation);
    }
    taken.push(...takenIf(answer, [relation, phrase]));
  }
  await forgotten(turn, taken);
  turn.steps.push(
    ...stepsOf(missing.length - taken.length, taken.length, names),
  );

  return "again";
}

function takenIf(answer: Bound, recorded: Recorded[number]): Recorded {
  return answer === "taken" ? [recorded] : [];
}

function heldInSet(relation: EdgeRelation): Held {
  return {
    waiting: `Utopia still holds ${relation} in an edge set and binds no phrase to it; push the repository again`,
  };
}

function stepsOf(bound: number, taken: number, names: string): string[] {
  return [
    ...(bound > 0 ? [`bound ${bound} phrases of ${names} again`] : []),
    ...(taken > 0
      ? [
          `left ${taken} phrases of ${names} as they stand: bound to another relation since`,
        ]
      : []),
  ];
}

/** The phrases bound elsewhere leave the record, so the way back does not ask for them again. */
async function forgotten(
  { deps, progress }: Turn,
  taken: Recorded,
): Promise<void> {
  if (taken.length === 0) {
    return;
  }
  const gone = new Set(taken.map(([, phrase]) => phrase.id));
  const kept = Object.entries(progress.unbound).map(([relation, phrases]) => [
    relation,
    phrases.filter(({ id }) => !gone.has(id)),
  ]);

  await deps.saveProgress({ ...progress, unbound: Object.fromEntries(kept) });
}
