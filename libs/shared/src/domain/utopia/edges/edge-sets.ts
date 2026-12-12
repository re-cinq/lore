// The contract of Utopia's edge-set route (re-cinq/utopia RC-055) as Lore writes it: one named, typed relation per edge, each end with the lines it relates when the node level carries them, and one whole set per request. A write replaces the set, so a re-push adds nothing twice and drops what is gone; a set past the bounds of one request is never cut, its caller keeps it out of the route and counts it.

import { createHash } from "node:crypto";

/** One end of an edge, named exactly, with the kind word its class is bound to. */
export interface EdgeEnd {
  name: string;
  kind: string;
}

/** `[start, end]`, 1-based and inclusive. */
export type EdgeLines = readonly [number, number];

/** One typed relation between two named entities, with the lines of each end it relates when known. */
export interface Edge {
  subject: EdgeEnd;
  predicate: string;
  object: EdgeEnd;
  subject_lines?: EdgeLines;
  object_lines?: EdgeLines;
}

/** The bounds one request keeps to (RC-055): a set past either is not written as edges. */
export interface EdgeLimits {
  edgesPerSet: number;
  bytesPerSet: number;
}

export const EDGE_LIMITS: EdgeLimits = {
  edgesPerSet: 2_000,
  bytesPerSet: 256 * 1024,
};

/** One set's edges, each once, in a fixed order. */
export interface EdgeSet {
  key: string;
  edges: Edge[];
}

/** The body of `PUT /sources/{id}/edge-sets`: one whole set. */
export interface EdgeSetRequest {
  set: string;
  /** Names the set's content, line ranges included: equality, not order. */
  revision: string;
  edges: Edge[];
}

/** What Utopia answers a write or a delete of one set. */
export interface EdgeSetOutcome {
  result: "created" | "updated" | "unchanged" | "deleted";
}

const KEY_ESCAPES: Readonly<Record<string, string>> = {
  "%": "%25",
  ">": "%3E",
  "#": "%23",
};

/** A path as a part of a set key: `%`, `>` and `#` are written `%25`, `%3E` and `%23`, as `>` joins a test file to a covered file and `#` starts a part or the outcome set, so no two paths give one key. */
export function setKeyPart(path: string): string {
  return path.replace(/[%>#]/g, (char) => KEY_ESCAPES[char] ?? char);
}

/** The edges once each, sorted, so one coverage always gives one set and one revision. */
export function edgeSetOf(key: string, edges: readonly Edge[]): EdgeSet {
  const byKey = new Map(edges.map((edge) => [wireOf(edge), edge]));

  return {
    key,
    edges: [...byKey.keys()].sort().map((wire) => byKey.get(wire)!),
  };
}

/** The set's revision: a hash of its edges in order, line ranges included, so a change that only moves lines is a new revision. */
export function edgeSetRevision(set: EdgeSet): string {
  return createHash("sha256")
    .update(JSON.stringify(set.edges.map(wireOf)))
    .digest("hex");
}

export type EdgeSetPlan =
  { ok: true; request: EdgeSetRequest } | { ok: false; reason: string };

/** The one request that writes the set, or why it cannot be one: a set past the bounds of one request is kept out of the edge route by its caller and counted, never cut. */
export function edgeSetRequest(
  set: EdgeSet,
  limits: EdgeLimits = EDGE_LIMITS,
): EdgeSetPlan {
  const { edgesPerSet, bytesPerSet } = limits;
  const request = {
    set: set.key,
    revision: edgeSetRevision(set),
    edges: set.edges,
  };
  const bytes = Buffer.byteLength(JSON.stringify(request));

  if (set.edges.length > edgesPerSet) {
    return refused(`${set.edges.length} edges; the limit is ${edgesPerSet}`);
  }

  return bytes > bytesPerSet
    ? refused(`${bytes} bytes; the limit is ${bytesPerSet}`)
    : { ok: true, request };
}

function refused(reason: string): EdgeSetPlan {
  return { ok: false, reason };
}

/** One canonical text per edge: fixed order, absent ranges as null. */
function wireOf(edge: Edge): string {
  return JSON.stringify([
    edge.subject.name,
    edge.subject.kind,
    edge.predicate,
    edge.object.name,
    edge.object.kind,
    edge.subject_lines ?? null,
    edge.object_lines ?? null,
  ]);
}
