// Every live edge of one source that touches an entity at either end, read by the entity's name (re-cinq/utopia RC-055: `GET /kbs/{kb}/sources/{source}/edges?name=&after=`), paged to the end: "all links of this file" in one read per 1,000 edges.

import type {
  EdgeEnd,
  EdgeLines,
} from "../../domain/utopia/edges/edge-sets.js";
import type { Requester } from "./utopia-client.js";

/** One edge as the route answers it, with the set that holds it and each end's reference when its writer gave one (domain/utopia/edges/edge-refs.ts). */
export interface ReadEdge {
  set: string;
  subject: EdgeEnd;
  predicate: string;
  object: EdgeEnd;
  subject_lines: EdgeLines | null;
  object_lines: EdgeLines | null;
  subject_ref?: string;
  object_ref?: string;
}

export type EdgesRead = (
  kbId: string,
  sourceId: string,
  name: string,
) => Promise<ReadEdge[]>;

interface EdgePage {
  edges?: unknown[];
  next?: string | null;
}

/** A page past the last one is never asked for: a page without `next` ends the read. */
export function edgesReader(request: Requester, token: string): EdgesRead {
  return async (kbId, sourceId, name) => {
    const edges: ReadEdge[] = [];
    let cursor: string | null = null;

    do {
      const query = new URLSearchParams({ name, limit: "1000" });

      if (cursor !== null) {
        query.set("after", cursor);
      }
      const page = await request<EdgePage>(
        `/kbs/${kbId}/sources/${sourceId}/edges?${query.toString()}`,
        { token, method: "GET" },
      );

      edges.push(...(page.edges ?? []).flatMap(readEdge));
      cursor = page.next ?? null;
    } while (cursor !== null);

    return edges;
  };
}

function readEdge(row: unknown): ReadEdge[] {
  const edge = row as Partial<ReadEdge>;

  return isComplete(edge)
    ? [
        {
          set: edge.set ?? "",
          subject: edge.subject,
          predicate: edge.predicate,
          object: edge.object,
          subject_lines: linesOf(edge.subject_lines),
          object_lines: linesOf(edge.object_lines),
          ...refOf("subject_ref", edge.subject_ref),
          ...refOf("object_ref", edge.object_ref),
        },
      ]
    : [];
}

function isComplete(
  edge: Partial<ReadEdge>,
): edge is Partial<ReadEdge> &
  Pick<ReadEdge, "subject" | "object" | "predicate"> {
  return Boolean(edge.subject?.name && edge.object?.name && edge.predicate);
}

/** An end's reference under its field; nothing for an end without one. */
function refOf<K extends "subject_ref" | "object_ref">(
  field: K,
  ref: unknown,
): Partial<Record<K, string>> {
  return typeof ref === "string" && ref !== ""
    ? ({ [field]: ref } as Record<K, string>)
    : {};
}

function linesOf(lines: unknown): EdgeLines | null {
  return Array.isArray(lines) &&
    lines.length === 2 &&
    lines.every((line) => Number.isInteger(line))
    ? [lines[0] as number, lines[1] as number]
    : null;
}
