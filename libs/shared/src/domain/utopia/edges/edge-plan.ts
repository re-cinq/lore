// The sets one writer has for one key of its ledger, each one request. A set past the bounds of one request is split into numbered sets (`<key>#<i>/<n>`), as re-cinq/utopia RC-055 has a caller do; nothing stays behind in the statement items.

import { createHash } from "node:crypto";
import {
  boundedSetKey,
  EDGE_LIMITS,
  edgeSetOf,
  edgeSetRequest,
  type Edge,
  type EdgeLimits,
  type EdgeSet,
} from "./edge-sets.js";

export interface EdgePlan {
  sets: EdgeSet[];
}

export const NO_EDGE_PLAN: EdgePlan = { sets: [] };

/** The sets of a ledger key, each under a key Utopia takes ({@link boundedSetKey}) and split into parts where one request does not hold it. */
export function edgePlanOf(
  sets: readonly EdgeSet[],
  limits: EdgeLimits = EDGE_LIMITS,
): EdgePlan {
  return {
    sets: sets.flatMap((set) =>
      partsOf({ ...set, key: boundedSetKey(set.key) }, limits),
    ),
  };
}

/** Two writers' plans for one key, as one. */
export function joinedPlans(...plans: EdgePlan[]): EdgePlan {
  return { sets: plans.flatMap((plan) => plan.sets) };
}

/** The set whole when it fits one request; else the fewest power-of-two parts that each fit. An edge goes to the part the whole edge hashes to, its lines included, so many edges between the same two ends spread over the parts too, and the parts stay the same until their number has to grow. One edge alone over the bytes stays a part of its own, which the writer names as failed. */
function partsOf(set: EdgeSet, limits: EdgeLimits): EdgeSet[] {
  if (edgeSetRequest(set, limits).ok) {
    return [set];
  }
  let count = 2;
  let parts = split(set, count);

  while (
    parts.some((part) => !edgeSetRequest(part, limits).ok) &&
    count < set.edges.length * 4
  ) {
    count *= 2;
    parts = split(set, count);
  }

  return parts.every((part) => edgeSetRequest(part, limits).ok)
    ? parts
    : packed(set, limits);
}

/** The edges in their sorted order, each part filled until the next edge would not fit under the longest numbered key it can get; the way out when hashing leaves a part too big. */
function packed(set: EdgeSet, limits: EdgeLimits): EdgeSet[] {
  const most = set.edges.length;
  const widest = `${set.key}#${most}/${most}`;
  const groups = set.edges.reduce<Edge[][]>((acc, edge) => {
    const last = acc.at(-1);
    const fits =
      last !== undefined &&
      edgeSetRequest(edgeSetOf(widest, [...last, edge]), limits).ok;

    return fits ? [...acc.slice(0, -1), [...last, edge]] : [...acc, [edge]];
  }, []);

  return groups.map((edges, index) =>
    edgeSetOf(`${set.key}#${index + 1}/${groups.length}`, edges),
  );
}

function split(set: EdgeSet, count: number): EdgeSet[] {
  const buckets = Array.from({ length: count }, (): Edge[] => []);

  set.edges.forEach((edge) => buckets[bucketOf(edge, count)].push(edge));

  return buckets.flatMap((edges, index) =>
    edges.length === 0
      ? []
      : [edgeSetOf(`${set.key}#${index + 1}/${count}`, edges)],
  );
}

/** Where an edge goes among `count` parts: by the whole edge, so edges that differ only in their lines still spread. */
function bucketOf(edge: Edge, count: number): number {
  const identity = JSON.stringify(edge);

  return createHash("sha256").update(identity).digest().readUInt32BE(0) % count;
}
