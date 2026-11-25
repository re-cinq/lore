// The line a spec link means in the file it cites: the line carrying its content hash, nearest the line it was written with. A link with no hash, or one whose hash the file no longer carries, means the line it was written with.
import { linesWithHash, nearestLine } from "../anchor-hash.js";

export interface AnchoredLink {
  line: number | null;
  hash: string | null;
}

export function resolveAnchorLine(
  link: AnchoredLink,
  source: string | null,
): number | null {
  if (source === null || link.hash === null) {
    return link.line;
  }

  return resolveAnchorAmong(link, linesWithHash(source, link.hash));
}

/** The same rule over the lines known to carry the link's hash, for a reader that holds those lines and not the file. */
export function resolveAnchorAmong(
  link: AnchoredLink,
  carrying: readonly number[],
): number | null {
  return nearestLine(carrying, link.line ?? 1) ?? link.line;
}
