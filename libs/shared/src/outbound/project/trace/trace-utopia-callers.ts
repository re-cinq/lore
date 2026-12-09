// The call graph read answered from the Utopia mirror: the definitions on the far side of a definition's `references` facts, each call confirmed against the caller's `code:` items as Lore last pushed them, since an entity's detail also keeps the facts of earlier versions.

import type { CallDirection, CodeCaller } from "./trace-port.js";
import { distinct, type Neighbour } from "./utopia-code-neighbours.js";
import { edgeKey, type UtopiaCodeGraph } from "./utopia-code-graph.js";

/** One hop of the call graph from every definition of the repo whose symbol is exactly `symbol`. A call counts only while the caller's `code:` items still state it, and a definition its file's `code:` items do not list, such as a callee in a file never pushed, is no answer. */
export async function utopiaCallers(
  graph: UtopiaCodeGraph,
  symbol: string,
  direction: CallDirection,
): Promise<CodeCaller[]> {
  const targets = await definitionsNamed(graph, symbol);
  const edges = await callEdgesOf(graph, targets, direction);
  const callers = await Promise.all(
    edges.map((edge) => standingCall(graph, edge)),
  );

  return callers.flatMap((caller) => (caller ? [caller] : []));
}

/** A call between two definitions, the one on the far side of it named. */
interface CallEdge {
  from: string;
  to: string;
  other: string;
}

/** The calls the targets' facts list, in or out, asked for all the targets together. */
async function callEdgesOf(
  graph: UtopiaCodeGraph,
  targets: Neighbour[],
  direction: CallDirection,
): Promise<CallEdge[]> {
  const others = await graph.neighboursOf(
    targets.map((target) => target.id),
    "references",
    direction === "callers" ? "in" : "out",
  );

  return targets.flatMap((target) =>
    (others.get(target.id) ?? []).map((other) =>
      callEdge(target, other, direction),
    ),
  );
}

function callEdge(
  target: Neighbour,
  other: Neighbour,
  direction: CallDirection,
): CallEdge {
  return direction === "callers"
    ? { from: other.name, to: target.name, other: other.name }
    : { from: target.name, to: other.name, other: other.name };
}

/** The far definition of a call the caller's file still makes, or null. */
async function standingCall(
  graph: UtopiaCodeGraph,
  edge: CallEdge,
): Promise<CodeCaller | null> {
  const callerFile = splitName(graph, edge.from)?.filePath;
  const calls = callerFile ? await graph.references(callerFile) : new Set();

  return calls.has(edgeKey(edge.from, edge.to))
    ? definitionOf(graph, edge.other)
    : null;
}

/** The definitions of the repo named `<repo>:<path>#<symbol>`, a method such as `Runner.step` by its whole symbol, found by the canonical name: the bare `known_as` name Lore pushes beside it is matched by Utopia only once its phrase alignment has bound it, which may take days. */
async function definitionsNamed(
  graph: UtopiaCodeGraph,
  symbol: string,
): Promise<Neighbour[]> {
  const found = await graph.definitionsOf(symbol);
  const standing = await Promise.all(
    distinct(found).map(async (entity) =>
      (await definitionOf(graph, entity.name))?.symbol === symbol
        ? [entity]
        : [],
    ),
  );

  return standing.flat();
}

async function definitionOf(
  graph: UtopiaCodeGraph,
  name: string,
): Promise<CodeCaller | null> {
  const named = splitName(graph, name);
  const definition =
    named &&
    (await graph.definitions(named.filePath)).find(
      (d) => d.symbol === named.symbol,
    );

  return named && definition ? { ...named, startLine: definition.start } : null;
}

/** `<repo>:<path>#<symbol>` as its file and symbol, or null for another shape. */
function splitName(
  graph: UtopiaCodeGraph,
  name: string,
): { filePath: string; symbol: string } | null {
  const qualified = graph.pathOf(name) ?? "";
  const cut = qualified.lastIndexOf("#");

  return cut > 0
    ? { filePath: qualified.slice(0, cut), symbol: qualified.slice(cut + 1) }
    : null;
}
