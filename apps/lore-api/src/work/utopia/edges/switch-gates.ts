// What must hold before a relation leaves a state (docs/building-lore/utopia-edge-switchover.md). Before `draining`, forward: Utopia answers the queue read. Before `writing`: Utopia's queue for the base is empty, the relation's phrases are unbound, and after that recompute no fact of it comes from a statement any more. Before `edges`: its phrases are still unbound and every set landed. Before `statements`, on the way back: the ledger's sets are deleted when it is the last relation, every set is rewritten without the relation, no edge set holds a fact of it, and its phrases are bound again.

import {
  stateOf,
  type EdgeStates,
} from "@re-cinq/lore-shared/utopia/edge-phases.js";
import {
  GROUPS,
  leavesAllStatements,
  relationsOf,
  type EdgeRelation,
  type Move,
} from "./switch-moves.js";
import type { UnboundPhrase } from "../../../outbound/utopia/edge-switch-ledger.js";
import { listed, type Held, type Turn } from "./switch-port.js";
import { bindRecorded } from "./switch-binding.js";

type Gate = (turn: Turn, move: Move) => Promise<Held>;

const OPEN: Gate = () => Promise.resolve("go");

const GATES: Readonly<Record<string, Gate>> = {
  "statements>draining": baseAnswers,
  "draining>writing": drainedAndUnbound,
  "writing>edges": unboundAndLanded,
  "draining>statements": goneAndBound,
};

/** The checks of a move; a move back into `draining`, and one from `edges` back to `writing`, has none of its own. */
export function gateOf(move: Move): Gate {
  return GATES[`${move.from}>${move.to}`] ?? OPEN;
}

/** Whether the checks of the move count the open sets. */
export function needsSetsLanded(move: Move): boolean {
  return [unboundAndLanded, goneAndBound].includes(gateOf(move));
}

/** Each check in turn, until one does not answer `go`. */
export async function firstHeld(
  checks: readonly (() => Promise<Held>)[],
): Promise<Held> {
  for (const check of checks) {
    const held = await check();

    if (held !== "go") {
      return held;
    }
  }

  return "go";
}

/** A relation leaves `statements` only when Utopia answers the queue read: a Utopia without the routes of RC-072 refuses it, the call fails, and nothing is drained that the job could not move on. */
async function baseAnswers({ deps }: Turn): Promise<Held> {
  await deps.base.pending();

  return "go";
}

/** The phrases go before the facts are counted: Utopia keeps a typed fact of an eternal relation for a statement its source stopped stating, as long as the phrase is bound, so the count reaches zero only through the unbinding's recompute. An unbinding ends the turn, so the queue is asked again before the facts are counted. */
function drainedAndUnbound(turn: Turn, move: Move): Promise<Held> {
  return firstHeld([
    () => queueEmpty(turn),
    () => unbindAll(turn, relationsOf(move)),
    () => noFactsLeft(turn, move, "statement"),
  ]);
}

/** A phrase bound again since the unbinding, as an ontology import binds it while the base holds no set of the relation yet, makes Utopia refuse the relation's sets: it is unbound again before the open sets are counted. */
function unboundAndLanded(turn: Turn, move: Move): Promise<Held> {
  return firstHeld([
    () => unbindAll(turn, relationsOf(move)),
    () => setsLanded(turn),
  ]);
}

async function setsLanded({ deps }: Turn): Promise<Held> {
  const open = await deps.openSets();

  return open === 0
    ? "go"
    : {
        waiting: `${open} edge sets have not landed; the next push of their files writes them again`,
      };
}

/** The cleanup comes before the open sets are counted: a delete that failed is an open set, and the cleanup is what sends it again. */
function goneAndBound(turn: Turn, move: Move): Promise<Held> {
  return firstHeld([
    () => cleanedUp(turn, move),
    () => setsLanded(turn),
    () => noFactsLeft(turn, move, "edge_set"),
    () => bindRecorded(turn, relationsOf(move)),
    () => queueEmpty(turn),
  ]);
}

async function queueEmpty({ deps }: Turn): Promise<Held> {
  const pending = await deps.base.pending();

  return pending === 0
    ? "go"
    : {
        waiting: `Utopia has ${pending} jobs queued or running for the knowledge base`,
      };
}

async function noFactsLeft(
  { deps }: Turn,
  move: Move,
  origin: "statement" | "edge_set",
): Promise<Held> {
  const source = origin === "statement" ? "statement items" : "edge sets";

  for (const relation of relationsOf(move)) {
    const facts = await deps.base.facts(relation, origin);

    if (facts > 0) {
      return {
        waiting: `${facts} facts of ${relation} still come from ${source}`,
      };
    }
  }

  return "go";
}

/** At the target the switch-over is done only when no set of a relation written as edges is open: a test file counts as reported once its row is written, which is before its sets are. */
export function landedAtTarget(turn: Turn): Promise<Held | "done"> {
  return writtenAsEdges(turn.states).length === 0
    ? Promise.resolve("done")
    : setsLanded(turn).then((held) => (held === "go" ? "done" : held));
}

/** Unbinds a phrase that stands bound again to a relation the repository writes as edges. */
export function writtenUnbound(turn: Turn): Promise<Held> {
  return unbindAll(turn, writtenAsEdges(turn.states));
}

/** The relations the repository writes as edges now, at `writing` or `edges`. */
function writtenAsEdges(states: EdgeStates): EdgeRelation[] {
  return GROUPS.flatMap(({ relations }) => relations).filter((relation) =>
    ["writing", "edges"].includes(stateOf(states, relation)),
  );
}

/** The phrases are recorded before the first is unbound, so a job that stops in between still knows what to bind on the way back. */
async function unbindAll(
  turn: Turn,
  relations: readonly EdgeRelation[],
): Promise<Held> {
  const bound = await boundOf(turn, relations);
  const phrases = bound.flatMap(([, held]) => held);

  if (phrases.length === 0) {
    return "go";
  }
  const what = `${phrases.length} phrases of ${relations.join(", ")}`;

  return alreadyDecided(turn, `unbind ${relations.join(", ")}`)
    ? stillBound(what)
    : unbound(turn, { bound, phrases, what });
}

interface Unbinding {
  bound: BoundByRelation;
  phrases: UnboundPhrase[];
  what: string;
}

async function unbound(
  turn: Turn,
  { bound, phrases, what }: Unbinding,
): Promise<Held> {
  const { saveProgress, base } = turn.deps;

  await saveProgress(withUnbound(turn, bound));

  for (const phrase of phrases) {
    await base.unbind(phrase);
  }
  turn.steps.push(`unbound ${what}`);

  return "again";
}

/** Whether this call already sent the decision; it is marked as sent when it was not. */
function alreadyDecided({ decided }: Turn, decision: string): boolean {
  const sent = decided.has(decision);

  decided.add(decision);

  return sent;
}

function stillBound(what: string): Held {
  return {
    waiting: `Utopia still lists ${what} as bound after this call decided them; ask again`,
  };
}

type BoundByRelation = [EdgeRelation, UnboundPhrase[]][];

async function boundOf(
  { deps }: Turn,
  relations: readonly EdgeRelation[],
): Promise<BoundByRelation> {
  const bound: BoundByRelation = [];

  for (const relation of relations) {
    bound.push([relation, await deps.base.bound(relation)]);
  }

  return bound;
}

/** The progress with the phrases found bound added to the ones recorded for each relation, each once. */
function withUnbound({ progress }: Turn, bound: BoundByRelation) {
  const merged = bound.map(([relation, phrases]) => {
    const known = progress.unbound[relation] ?? [];
    const ids = new Set(phrases.map((phrase) => phrase.id));

    return [relation, [...known.filter(({ id }) => !ids.has(id)), ...phrases]];
  });

  return {
    ...progress,
    unbound: { ...progress.unbound, ...Object.fromEntries(merged) },
  };
}

/** The way back ends with the ledger's sets deleted: once every relation is at `statements` the mirror has no edge writer, so a set left behind would stay in Utopia. */
async function cleanedUp(
  { deps, states, steps }: Turn,
  move: Move,
): Promise<Held> {
  if (!leavesAllStatements(states, move)) {
    return "go";
  }
  const { owners, failed } = await deps.cleanUpSets();

  if (failed.length > 0) {
    return { waiting: `edge sets not deleted: ${listed(failed)}` };
  }

  if (owners > 0) {
    steps.push(`deleted the edge sets the ledger held for ${owners} files`);
  }

  return "go";
}
