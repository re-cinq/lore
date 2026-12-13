// The contract of Utopia's edge-set route (re-cinq/utopia RC-055) as Lore writes it: one named, typed relation per edge, each end with the lines it relates when the node level carries them and the reference that names what those lines mean (edge-refs.ts), and one whole set per request. A write replaces the set, so a re-push adds nothing twice and drops what is gone; a set past the bounds of one request is never cut, its caller keeps it out of the route and counts it.

import { createHash } from "node:crypto";
import { isSendableRef, utf8Prefix } from "./edge-refs.js";

/** One end of an edge, named exactly, with the kind word its class is bound to. */
export interface EdgeEnd {
  name: string;
  kind: string;
}

/** `[start, end]`, 1-based and inclusive. */
export type EdgeLines = readonly [number, number];

/** One typed relation between two named entities, with the lines of each end it relates when known, and each end's reference when its writer names one. Two edges apart only in a reference are two edges. */
// eslint-disable-next-line re-lint/no-row-types-outside-models -- the body Utopia's edge-set route takes (re-cinq/utopia RC-055), not a table
export interface Edge {
  subject: EdgeEnd;
  predicate: string;
  object: EdgeEnd;
  subject_lines?: EdgeLines;
  object_lines?: EdgeLines;
  subject_ref?: string;
  object_ref?: string;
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
  /** Names the set's content, line ranges and references included: equality, not order. */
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

/** Utopia's limit on a set key, in UTF-8 bytes (RC-055). */
export const SET_KEY_BYTES = 1024;

/** The longest part suffix a key can get: `#<n>/<n>` for the largest count a part number can hold. */
export const LONGEST_PART_SUFFIX = `#${Number.MAX_SAFE_INTEGER}/${Number.MAX_SAFE_INTEGER}`;

/** Marks a short key: a key of the normal form holds `%` only in `%25`, `%3E` and `%23`, so no such key holds `%~`. */
const SHORT_KEY_MARK = "%~";

/** How much of a long key its short form keeps readable, in bytes: with the mark, a 64-character hash and the longest part suffix it stays under {@link SET_KEY_BYTES}. */
const SHORT_KEY_PREFIX_BYTES = 900;

/** The key as Utopia takes it: a key that, with the longest part suffix it can get, stays within {@link SET_KEY_BYTES} is kept as it is; a longer one becomes its first bytes, cut at a character, `%~` and the SHA-256 of the whole key, so two long keys stay apart and none equals a key of the normal form. */
export function boundedSetKey(key: string): string {
  if (Buffer.byteLength(key + LONGEST_PART_SUFFIX) <= SET_KEY_BYTES) {
    return key;
  }
  const hash = createHash("sha256").update(key).digest("hex");

  return `${utf8Prefix(key, SHORT_KEY_PREFIX_BYTES)}${SHORT_KEY_MARK}${hash}`;
}

/** The edges once each, sorted, so one coverage always gives one set and one revision. Two edges apart only in a reference stay two. A reference Utopia would refuse is left off its edge, which keeps its lines, so no set fails for one. */
export function edgeSetOf(key: string, edges: readonly Edge[]): EdgeSet {
  const byKey = new Map(
    edges.map(withSendableRefs).map((edge) => [wireOf(edge), edge]),
  );

  return {
    key,
    edges: [...byKey.keys()].sort().map((wire) => byKey.get(wire)!),
  };
}

/** The set's revision: a hash of its edges in order, line ranges and references included, so a change that only moves lines, or only renames what an end means, is a new revision. */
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

/** The edge with each reference Utopia takes ({@link isSendableRef}), and without one it would refuse. */
function withSendableRefs(edge: Edge): Edge {
  const { subject_ref: subjectRef, object_ref: objectRef, ...rest } = edge;

  return {
    ...rest,
    ...(isSendable(subjectRef) ? { subject_ref: subjectRef } : {}),
    ...(isSendable(objectRef) ? { object_ref: objectRef } : {}),
  };
}

function isSendable(ref: string | undefined): ref is string {
  return ref !== undefined && isSendableRef(ref);
}

/** One canonical text per edge: fixed order, absent ranges as null, then the two references when the edge carries either, so an edge without references reads as it did before ends carried them. */
function wireOf(edge: Edge): string {
  const refs = [edge.subject_ref ?? null, edge.object_ref ?? null];

  return JSON.stringify([
    edge.subject.name,
    edge.subject.kind,
    edge.predicate,
    edge.object.name,
    edge.object.kind,
    edge.subject_lines ?? null,
    edge.object_lines ?? null,
    ...(refs.some((ref) => ref !== null) ? refs : []),
  ]);
}
