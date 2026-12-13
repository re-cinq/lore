// The reference an end of an edge may carry (re-cinq/utopia RC-055, in Utopia `0.1.0-re.104`): text the writer chooses, which Utopia stores, returns with the edge and never resolves, and which is part of the edge's identity. Lore names with it what the end's lines only point at: a statement by its name, a test by its name, a code link by the hash of the line it cites, each resolved when the edge is read.

import { createHash } from "node:crypto";

/** Utopia's limit on a reference, in UTF-8 bytes. */
export const REF_BYTES = 512;

/** Sets the hash of a shortened reference off from the bytes it keeps. */
const SHORT_REF_MARK = "%~";

/** How much of a long name its short reference keeps readable, in bytes: with the mark and a 64-character hash it is exactly {@link REF_BYTES}. */
const SHORT_REF_PREFIX_BYTES = REF_BYTES - SHORT_REF_MARK.length - 64;

/** Whether Utopia takes the text as a reference: not empty, no NUL, at most {@link REF_BYTES} bytes. */
export function isSendableRef(ref: string): boolean {
  return (
    ref !== "" && !ref.includes("\0") && Buffer.byteLength(ref) <= REF_BYTES
  );
}

/** A test's identity, the one form its name is written and compared in: lower-cased, each run of whitespace one space, trimmed. It is the key Utopia folds an entity's name to, by which the statement items match the test a spec link names to the test a report names: a runner keeps a title as written, and a markdown link's label has its whitespace collapsed. */
export function testIdentity(name: string): string {
  return name.replace(/\s+/g, " ").trim().toLowerCase();
}

/** A test's reference: its identity ({@link testIdentity}), shortened when over a reference's bytes ({@link boundedRef}), so a report and a document that spell one test differently give one reference. */
export function testRefOf(name: string): string {
  return boundedRef(testIdentity(name));
}

/** A name as a reference: itself within {@link REF_BYTES}; a longer one becomes the first bytes of its lower-cased form, cut at a character, `%~` and the SHA-256 of that form. Names are compared without case, so two spellings of one long name give one reference, and two long names stay apart. */
export function boundedRef(name: string): string {
  const lower = name.toLowerCase();

  if (Buffer.byteLength(lower) <= REF_BYTES) {
    return Buffer.byteLength(name) <= REF_BYTES ? name : lower;
  }
  const hash = createHash("sha256").update(lower).digest("hex");

  return `${utf8Prefix(lower, SHORT_REF_PREFIX_BYTES)}${SHORT_REF_MARK}${hash}`;
}

/** The text's first bytes, at most `bytes`, ending before a character the cut would split. */
export function utf8Prefix(text: string, bytes: number): string {
  const encoded = Buffer.from(text, "utf8");
  let end = Math.min(bytes, encoded.length);

  while (end > 0 && end < encoded.length && (encoded[end] & 0xc0) === 0x80) {
    end -= 1;
  }

  return encoded.subarray(0, end).toString("utf8");
}
