// Reads the statement tuple a `code:` item of the `test-coverage` source is searched as (the shape domain/utopia/statements.ts pushes) into the readable lines of a code item.

import type { Entity, Statement } from "../../../domain/utopia/statements.js";

interface Tuple {
  e: Entity[];
  s: Statement[];
}

/** The item's lines, or the hit text as it came when it is no tuple (a chunk of a split item). */
export function coverageText(externalId: string, hitText: string): string {
  const tuple = parseTuple(hitText);

  if (!tuple) {
    return `${externalId}\n${hitText.trim()}`.trim();
  }
  const render = RENDERERS[externalId.slice(0, externalId.indexOf(":"))];

  return (render ? render(externalId, tuple) : [externalId]).join("\n");
}

const RENDERERS: Record<
  string,
  ((externalId: string, tuple: Tuple) => string[]) | undefined
> = { code: codeLines };

function parseTuple(text: string): Tuple | null {
  try {
    const parsed: Partial<Tuple> = JSON.parse(text);

    return Array.isArray(parsed.e) && Array.isArray(parsed.s)
      ? { e: parsed.e, s: parsed.s }
      : null;
  } catch {
    return null;
  }
}

/** The file, then each definition it defines on its own line, a method indented under the class that contains it. */
function codeLines(externalId: string, tuple: Tuple): string[] {
  const [file] = namesOfKind(tuple, "SourceFile");
  const methods = containedDefinitions(tuple);
  const topLevel = objectsOf(tuple, file, "defines").filter(
    (symbol) => !methods.has(symbol),
  );

  return [
    file ? fileOf(tuple, file) : externalId.slice("code:".length),
    ...topLevel.flatMap((symbol) => [
      `  ${definitionLine(tuple, symbol)}`,
      ...objectsOf(tuple, symbol, "contains").map(
        (method) => `    ${definitionLine(tuple, method)}`,
      ),
    ]),
  ];
}

/** The definitions a definition contains: a class's methods, drawn under it rather than at the top level. */
function containedDefinitions(tuple: Tuple): Set<string> {
  const definitions = new Set(namesOfKind(tuple, "CodeDefinition"));

  return new Set(
    tuple.s.flatMap((row) =>
      row[2] === "contains" && row[3] && definitions.has(row[1])
        ? [row[3]]
        : [],
    ),
  );
}

/** `<kind> <symbol> (L<start>-L<end>[, exported])` and what it extends, implements and references, each by bare symbol. */
function definitionLine(tuple: Tuple, symbol: string): string {
  const start = valueOf(tuple, symbol, "line_start");
  const end = valueOf(tuple, symbol, "line_end");
  const exported = valueOf(tuple, symbol, "exported") === "true";
  const kind = valueOf(tuple, symbol, "kind");
  const head = `${kind ? `${kind} ` : ""}${valueOf(tuple, symbol, "symbol")} (L${start}-L${end}${exported ? ", exported" : ""})`;
  const links = ["extends", "implements", "references"].flatMap((phrase) => {
    const targets = objectsOf(tuple, symbol, phrase);

    return targets.length > 0
      ? [
          `${phrase} ${targets.map((target) => bareSymbol(tuple, target)).join(", ")}`,
        ]
      : [];
  });

  return [head, ...links].join(" ");
}

/** A definition's `symbol` row, or the part of its name after the last `#` for one the item only names. */
function bareSymbol(tuple: Tuple, definition: string): string {
  return (
    valueOf(tuple, definition, "symbol") ||
    definition.slice(definition.lastIndexOf("#") + 1)
  );
}

/** The file's `path` row, or its entity name with the leading `<repo>:` dropped when the item only names the file. */
function fileOf(tuple: Tuple, file: string): string {
  const path = valueOf(tuple, file, "path");
  const [repo] = namesOfKind(tuple, "Repository");

  return (
    path ||
    (repo && file.startsWith(`${repo}:`) ? file.slice(repo.length + 1) : file)
  );
}

function namesOfKind(tuple: Tuple, kind: string): string[] {
  return tuple.e.flatMap(([name, entityKind]) =>
    entityKind === kind ? [name] : [],
  );
}

function objectsOf(tuple: Tuple, subject: string, phrase: string): string[] {
  return tuple.s.flatMap((row) =>
    row[1] === subject && row[2] === phrase && row[3] ? [row[3]] : [],
  );
}

function valueOf(tuple: Tuple, subject: string, phrase: string): string {
  const row = tuple.s.find((s) => s[1] === subject && s[2] === phrase);

  return row?.[4] ?? row?.[3] ?? "";
}
