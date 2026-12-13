const DEPENDENCY_PHRASE =
  /\b(?:depends\s+on|blocked\s+by|after|needs|requires)\b[*_]*:?[*_]*[^\S\r\n]+(#\d+(?:\s*(?:,|and|&)?\s*#\d+)*)/gi;

const FENCED_CODE_BLOCK = /^(```|~~~)[\s\S]*?^\1.*$/gm;

const QUOTED_LINE = /^\s*>.*$/gm;

/** The issue numbers a ticket's text says it waits on, once each, never its own and never another repository's. */
export function writtenDependencies(
  body: string,
  selfNumber: number,
): number[] {
  const prose = body.replace(FENCED_CODE_BLOCK, "").replace(QUOTED_LINE, "");
  const numbers = [...prose.matchAll(DEPENDENCY_PHRASE)].flatMap(
    ([, references]) =>
      [...references.matchAll(/#(\d+)/g)].map(([, digits]) => Number(digits)),
  );

  return [...new Set(numbers)].filter((number) => number !== selfNumber);
}
