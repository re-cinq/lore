// Whether an outside service may start a line by its id: a spelling the floor's path takes as one segment, and no line Lore still runs as its own.
import { refuse, type Refusal } from "./line-start-problem.js";

export interface LineIdDeps {
  /** Lore's own lines, which an outside service may not start; read only once every earlier check passed, and a rejection is thrown on. */
  shippedLines(): Promise<ReadonlySet<string>>;
  /** The lines the organisation pack supplies: a shipped line among them is the pack's own version, which an outside service may start. Read only for a shipped line. */
  packLines(): Promise<ReadonlySet<string>>;
}

/** A line id the floor's path takes as one segment: no slash, dot, percent sign, space or capital letter can reach a shipped line by another spelling. */
const LINE_ID = /^[a-z0-9][a-z0-9-]*$/;

export async function lineIdRefusal(
  deps: LineIdDeps,
  lineId: string,
): Promise<Refusal | null> {
  if (!LINE_ID.test(lineId)) {
    return refuse(
      "line_not_allowed",
      "The line id must be lowercase letters, digits and dashes.",
    );
  }

  return (await isLoresOwnLine(deps, lineId))
    ? refuse(
        "line_not_allowed",
        "The line is one Lore ships, which an outside service may not start.",
      )
    : null;
}

/** A shipped line the organisation pack replaced is the pack's line, no longer Lore's own. */
async function isLoresOwnLine(
  deps: LineIdDeps,
  lineId: string,
): Promise<boolean> {
  return (
    (await deps.shippedLines()).has(lineId) &&
    !(await deps.packLines()).has(lineId)
  );
}
