import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { testLinksOfDoc } from "@re-cinq/lore-shared/spec-link-parser.js";

/** A file's line count as the `spec-links` CI check counts it: a last line without a trailing newline counts. */
export function countLines(content) {
  const breaks = content.split("\n").length - 1;

  return content !== "" && !content.endsWith("\n") ? breaks + 1 : breaks;
}

const MISSING = { lines: null, outside: false };
const OUTSIDE = { lines: null, outside: true };

/** What a link's path holds, read once per document: its line count, MISSING when it is no file (a dead link is `re-lint/no-dead-md-links`'s to report), or OUTSIDE when it resolves, lexically or through a symlink, outside the checkout, which is never read. */
function targetReader(repoRoot) {
  const root = realPath(repoRoot) ?? resolve(repoRoot);
  const targets = new Map();

  return (path) => {
    if (!targets.has(path)) {
      targets.set(path, targetOf(root, resolve(root, path)));
    }

    return targets.get(path);
  };
}

function targetOf(root, file) {
  if (!isInside(root, file)) {
    return OUTSIDE;
  }

  const real = realPath(file);

  if (real === null) {
    return MISSING;
  }

  return isInside(root, real) ? linesOfFile(real) : OUTSIDE;
}

function isInside(root, file) {
  const rel = relative(root, file);

  return (
    rel !== "" &&
    rel !== ".." &&
    !rel.startsWith(`..${sep}`) &&
    !isAbsolute(rel)
  );
}

function realPath(file) {
  try {
    return realpathSync(file);
  } catch {
    return null;
  }
}

function linesOfFile(file) {
  try {
    return statSync(file).isFile()
      ? { lines: countLines(readFileSync(file, "utf8")), outside: false }
      : MISSING;
  } catch {
    return MISSING;
  }
}

/** What is wrong with one test link: misplaced in its statement, a path outside the checkout, or a `#Lnn` outside the file it cites. */
function problemsOf(link, targetFor) {
  const problems = link.misplaced
    ? [{ messageId: "misplaced", data: { path: link.path } }]
    : [];
  const target = targetFor(link.path);

  if (target.outside) {
    problems.push({ messageId: "outside", data: { path: link.path } });
  }

  if (pastEnd(link.line, target.lines)) {
    problems.push({
      messageId: "pastEnd",
      data: {
        path: link.path,
        line: String(link.line),
        lines: String(target.lines),
      },
    });
  }

  return problems;
}

function pastEnd(line, lines) {
  return line !== null && lines !== null && (line < 1 || line > lines);
}

/** Reports, through the repo's own spec-link parser, every test link the CI `spec-links` check would fail as misplaced or past the end of its file, so the finding shows locally and in the editor instead of only on the pull request. */
const rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report a spec or ADR test link that is not at the end of its statement, or whose #Lnn is past the end of the file it cites.",
    },
    schema: [
      {
        type: "object",
        properties: { repoRoot: { type: "string" } },
        additionalProperties: false,
      },
    ],
    messages: {
      misplaced:
        "The link to {{path}} must sit at the end of its statement, or it validates nothing: move it into the statement's closing link group, and any text after it before that group.",
      outside:
        "{{path}} resolves outside the checkout: a spec link must cite a file inside the repository.",
      pastEnd:
        "{{path}}#L{{line}} is past the end of the file ({{lines}} lines).",
    },
  },
  create(context) {
    const repoRoot = context.options[0]?.repoRoot ?? context.cwd;

    return {
      "root:exit"() {
        const docPath = relative(repoRoot, context.filename)
          .split(sep)
          .join("/");
        const targetFor = targetReader(repoRoot);

        for (const link of testLinksOfDoc(docPath, context.sourceCode.text)) {
          for (const problem of problemsOf(link, targetFor)) {
            context.report({
              loc: { line: link.statementLine ?? 1, column: 1 },
              ...problem,
            });
          }
        }
      },
    };
  },
};

export default rule;
