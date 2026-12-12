/** Pure markdown helpers for ReadmeBox; extracted for unit-testability without JSX. */
export function resolveUrl(url: string, base: string): string {
  if (/^(https?:|mailto:|#)/i.test(url)) {
    return url;
  }

  // Other absolute schemes (javascript:, data:, vbscript:, …) blanked to defeat `new URL` pass-through.
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) {
    return "";
  }

  if (!base) {
    return url;
  }

  try {
    return new URL(url, base).toString();
  } catch {
    return url;
  }
}

export function splitBlocks(markdown: string): string[] {
  return markdown
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);
}

const FENCE = /^\s*(```|~~~)/;
/** A block that is not running prose: a heading, list, quote, table, rule, link definition or comment. */
const NOT_PROSE =
  /^(#|[-*+]\s|\d+[.)]\s|>|\||-{3,}|\*{3,}|_{3,}|\[[^\]]+\]:|<!--)|\n(=+|-+)\s*$/;
/** A picture in any of its forms: a linked badge, a markdown image, a reference image, a raw <img>. */
const PICTURE =
  /\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)|!\[[^\]]*\]\([^)]*\)|!\[[^\]]*\]\[[^\]]*\]|<img\b[^>]*>/gi;
const TAG = /<[^>]+>/g;

interface Scan {
  inFence: boolean;
  lead: string | null;
}

/** The README's first paragraph of text, its pictures dropped; null when it has none. A block inside a fenced code sample is never one, though a blank line splits it. */
export function leadParagraph(markdown: string): string | null {
  return splitBlocks(markdown).reduce<Scan>(scanBlock, {
    inFence: false,
    lead: null,
  }).lead;
}

function scanBlock(scan: Scan, block: string): Scan {
  const fences = fenceLines(block);
  const text = scan.inFence || fences > 0 ? "" : proseOf(block);

  return {
    inFence: fences % 2 === 1 ? !scan.inFence : scan.inFence,
    lead: scan.lead ?? (text.replace(TAG, "").trim() ? text : null),
  };
}

/** A block of running prose without its pictures; empty for any other kind of block. */
function proseOf(block: string): string {
  return NOT_PROSE.test(block) ? "" : withoutPictures(block);
}

function fenceLines(block: string): number {
  const lines = block.split("\n");

  return lines.filter((line) => FENCE.test(line)).length;
}

function withoutPictures(block: string): string {
  return block
    .replace(PICTURE, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +([.,;:!?])/g, "$1")
    .trim();
}
