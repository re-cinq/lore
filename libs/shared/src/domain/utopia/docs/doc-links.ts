// The links one statement of a document carries, by the relation each names.

import {
  parseCodeLinksInStatement,
  resolveLinkPath,
  trailingLinkHrefs,
  type SpecLinkRef,
} from "../../spec-link-parser.js";
import type { EdgeRelation } from "../edges/edge-assumptions.js";

/** Whether a relation leaves the statement items for the document's edge set; none does by default. */
export type LeftOut = (relation: EdgeRelation) => boolean;

/** A statement's links by the relation they name, a relation for which `skip` holds giving none. */
export function linksByRelation(
  names: { path: string },
  text: string,
  testLinks: SpecLinkRef[],
  skip: LeftOut,
) {
  const unless = <T>(relation: EdgeRelation, links: T[]) =>
    skip(relation) ? [] : links;

  return {
    validated_by: unless("validated_by", testLinks),
    implemented_by: unless("implemented_by", parseCodeLinksInStatement(text)),
    decided_by: unless("decided_by", adrPathsOf(names, text)),
  };
}

const ADR_PATH = /^adrs\/.+\.md$/;

export function adrPathsOf(names: { path: string }, text: string): string[] {
  return trailingLinkHrefs(text)
    .map((href) => resolveLinkPath(href.replace(/#.*$/, ""), names.path))
    .filter((path) => ADR_PATH.test(path));
}
