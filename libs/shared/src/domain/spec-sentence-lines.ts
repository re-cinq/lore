// Where each sentence of a paragraph stands: its first and last line. The paragraph's lines, joined by one space with whitespace collapsed, are the text the sentences were cut from, so an offset into it falls on one line.

export interface LineSpanOf {
  line: number;
  endLine: number;
}

/** A sentence not found in the paragraph, which the splitter never gives, spans the whole paragraph. */
export function sentenceLines(
  paragraph: readonly string[],
  startLine: number,
  sentences: readonly string[],
): LineSpanOf[] {
  const flatLines = paragraph.map((line) => line.replace(/\s+/g, " "));
  const lineAt = lineOfOffset(flatLines, startLine);
  const flat = flatLines.join(" ").trim();
  const whole = { line: startLine, endLine: startLine + paragraph.length - 1 };
  let cursor = 0;

  return sentences.map((sentence) => {
    const at = flat.indexOf(sentence, cursor);

    if (at === -1) {
      return whole;
    }
    cursor = at + sentence.length;

    return { line: lineAt(at), endLine: lineAt(cursor - 1) };
  });
}

/** The line an offset into the joined lines falls on. */
function lineOfOffset(
  flatLines: readonly string[],
  startLine: number,
): (offset: number) => number {
  const ends = flatLines.reduce<number[]>(
    (acc, line) => [...acc, (acc.at(-1) ?? -1) + line.length + 1],
    [],
  );

  return (offset) => startLine + ends.findIndex((end) => offset < end);
}
