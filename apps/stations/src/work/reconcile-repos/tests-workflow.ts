// Moves a repository's own lore-tests.yml onto GitHub identity tokens (specs/machine-callers-own-credentials FR-249a to FR-249c). An agent wrote that file for the repository's toolchain, so only its authentication is rewritten and every other line stays as it was.
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";

export const LORE_TESTS_WORKFLOW_PATH = ".github/workflows/lore-tests.yml";

export type TestsWorkflowMove =
  | { kind: "moved" }
  | { kind: "rewrite"; content: string }
  | { kind: "manual"; reason: string };

/** What a person has to do when the file is not in a shape this rewrite recognises. */
export const MANUAL_EDIT =
  "In the step that runs lore-code-trace, replace the LORE_INGEST_TOKEN secret with `LORE_CI_AUTH: identity`, and give its job `permissions` of `contents: read` and `id-token: write`.";

const SECRET = "LORE_INGEST_TOKEN";
const SECRET_ENV =
  /^\s+LORE_INGEST_TOKEN:\s*\$\{\{\s*secrets\.LORE_INGEST_TOKEN\s*\}\}\s*$/;
const AUTH_ENV = /^\s+LORE_CI_AUTH:/;
const GRANT = /^\s*id-token:/;

/** One change to a line: its replacement (null drops it) and lines to add after it. */
interface Edit {
  replace?: string | null;
  after?: string[];
}

class Unrecognised extends Error {}

/** True when a workflow reads the LORE_INGEST_TOKEN secret on a line that is not a comment: the one thing that stops working when the shared token is withdrawn. */
export function readsIngestSecret(text: string): boolean {
  return text.split("\n").some((line) => reads(line, `secrets.${SECRET}`));
}

/** A file that reads no LORE_INGEST_TOKEN secret is moved already; one that does is rewritten, or handed to a person with the reason when its shape is not one this knows. */
export function moveTestsWorkflow(text: string): TestsWorkflowMove {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(eol);

  if (!readsIngestSecret(text)) {
    return { kind: "moved" };
  }

  try {
    return { kind: "rewrite", content: rewrite(lines).join(eol) };
  } catch (error) {
    if (error instanceof Unrecognised) {
      return { kind: "manual", reason: error.message };
    }
    throw error;
  }
}

function rewrite(lines: string[]): string[] {
  const edits = new Map<number, Edit>();
  const steps = lines.flatMap((line, at) =>
    SECRET_ENV.test(line) ? [at] : [],
  );

  for (const at of steps) {
    enforceReportStep(lines, at);
    edits.set(at, { replace: authLine(lines, at) });
  }
  enforceNoOtherRead(lines, edits);

  for (const job of new Set(steps.map((at) => jobOf(lines, at)))) {
    grant(lines, job, edits);
  }

  return applied(lines, edits);
}

function applied(lines: string[], edits: Map<number, Edit>): string[] {
  return lines.flatMap((line, at) => {
    const edit = edits.get(at);
    const kept = edit?.replace === undefined ? [line] : [edit.replace];

    return [...kept.filter((l) => l !== null), ...(edit?.after ?? [])];
  });
}

/** The secret's line becomes LORE_CI_AUTH, or goes where the step's env already passes one. */
function authLine(lines: string[], at: number): string | null {
  const depth = indent(lines[at]);
  const siblings = block(lines, at, depth);

  return siblings.some((line) => AUTH_ENV.test(line))
    ? null
    : `${" ".repeat(depth)}LORE_CI_AUTH: identity`;
}

/** The lines around `at` that sit at `depth` or deeper: the mapping the line belongs to. */
function block(lines: string[], at: number, depth: number): string[] {
  const inside = (line: string) => blank(line) || indent(line) >= depth;
  let from = at;
  let to = at;

  while (from > 0 && inside(lines[from - 1])) {
    from -= 1;
  }

  while (to < lines.length - 1 && inside(lines[to + 1])) {
    to += 1;
  }

  return lines.slice(from, to + 1);
}

function enforceReportStep(lines: string[], at: number): void {
  let start = at;

  while (start > 0 && !/^\s*-\s/.test(lines[start])) {
    start -= 1;
  }
  const step = [
    lines[start],
    ...block(lines, start + 1, indent(lines[start]) + 1),
  ];

  enforceTrue(
    step.some((line) => reads(line, "lore-code-trace")),
    Unrecognised,
    `the step that reads the secret on line ${at + 1} does not run lore-code-trace`,
  );
}

function enforceNoOtherRead(lines: string[], edits: Map<number, Edit>): void {
  const other = lines.findIndex(
    (line, at) => !edits.has(at) && reads(line, SECRET),
  );

  if (other !== -1) {
    throw new Unrecognised(`${SECRET} is still read on line ${other + 1}`);
  }
}

/** The line that opens the job a step belongs to. */
function jobOf(lines: string[], at: number): number {
  const jobs = lines.findIndex((line) => /^jobs:\s*(?:#.*)?$/.test(line));
  const first = lines.findIndex((line, i) => i > jobs && !blank(line));

  enforceTrue(
    !(jobs === -1 || first === -1 || first > at),
    Unrecognised,
    "no `jobs:` mapping holds the step",
  );
  const depth = indent(lines[first]);
  let job = at;

  while (job > jobs && (blank(lines[job]) || indent(lines[job]) !== depth)) {
    job -= 1;
  }

  return job;
}

/** id-token write goes into the job's own permissions when it has them, else the workflow's, else a new block on the job that keeps contents read. */
function grant(lines: string[], job: number, edits: Map<number, Edit>): void {
  const key = lines.findIndex((line, i) => i > job && !blank(line));
  const depth = indent(lines[key]);
  const own = permissionsAt(lines, job + 1, depth);
  const shared = own === -1 ? permissionsAt(lines, 0, 0) : own;

  if (shared !== -1) {
    grantIn(lines, shared, edits);

    return;
  }
  const pad = " ".repeat(depth);

  edits.set(job, {
    after: [
      `${pad}permissions:`,
      `${pad}  contents: read`,
      `${pad}  id-token: write`,
    ],
  });
}

/** The `permissions:` key at `depth` in the mapping that starts at `from`, or -1. */
function permissionsAt(lines: string[], from: number, depth: number): number {
  for (let i = from; i < lines.length; i += 1) {
    if (!blank(lines[i]) && indent(lines[i]) < depth) {
      return -1;
    }

    if (indent(lines[i]) === depth && /^\s*permissions:/.test(lines[i])) {
      return i;
    }
  }

  return -1;
}

function grantIn(lines: string[], at: number, edits: Map<number, Edit>): void {
  const children = childrenOf(lines, at);

  enforceTrue(
    /^\s*permissions:\s*$/.test(lines[at]) && children.length > 0,
    Unrecognised,
    `permissions are written on one line (line ${at + 1})`,
  );
  const line = `${" ".repeat(indent(lines[children[0]]))}id-token: write`;
  const set = children.find((i) => GRANT.test(lines[i]));
  const last = children[children.length - 1];

  if (set !== undefined) {
    edits.set(set, { replace: line });

    return;
  }
  edits.set(last, { ...edits.get(last), after: [line] });
}

/** The lines of the mapping under the key at `at`, without blanks and comments. */
function childrenOf(lines: string[], at: number): number[] {
  const depth = indent(lines[at]);
  const children = [];

  for (let i = at + 1; i < lines.length && inside(lines[i], depth); i += 1) {
    if (!blank(lines[i])) {
      children.push(i);
    }
  }

  return children;
}

function inside(line: string, depth: number): boolean {
  return blank(line) || indent(line) > depth;
}

/** True when a line that is not a comment holds the text. */
function reads(line: string, text: string): boolean {
  return !line.trimStart().startsWith("#") && line.includes(text);
}

function blank(line: string): boolean {
  const text = line.trim();

  return text === "" || text.startsWith("#");
}

function indent(line: string): number {
  return line.length - line.trimStart().length;
}
