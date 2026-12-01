// Finds `#Lnn` markdown links that no longer land on a live line: the target file is missing, the line is past the end, blank, or a comment. Pure and synchronous; the caller supplies the paths that exist and the contents it read at the branch head.

export interface RottenAnchor {
  /** The markdown file holding the link. */
  doc: string;
  /** The link target as written, e.g. `../../src/a.ts#L4`. */
  link: string;
  /** The repo path the link resolved to. */
  target: string;
  reason: "missing file" | "past end of file" | "blank line" | "comment line";
}

interface Doc {
  path: string;
  content: string;
}

/** What the repository holds at the branch head: every path that exists, and the content of those a caller read. */
export interface HeadFiles {
  exists: Set<string>;
  contents: Map<string, string>;
}

interface AnchorLink {
  doc: string;
  link: string;
  written: string;
  line: number;
  paths: string[];
  target: string | undefined;
}

const ANCHOR_LINK = /\]\(([^)\s#]+)#L(\d+)(?:-L?\d+)?\)/g;
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const COMMENT_LINE = /^\s*(\/\/|#|\/\*|\*\/|\*(?:\s|$)|--|;)/;

/** The distinct existing files the docs' links point at, which are the ones to read before judging them. */
export function targetsToRead(docs: Doc[], exists: Set<string>): string[] {
  const targets = docs
    .flatMap((doc) => linksOf(doc, exists))
    .flatMap((anchor) => (anchor.target === undefined ? [] : [anchor.target]));

  return [...new Set(targets)];
}

export function findRottenAnchors(
  docs: Doc[],
  files: HeadFiles,
): RottenAnchor[] {
  return docs
    .flatMap((doc) => linksOf(doc, files.exists))
    .flatMap((anchor) => {
      const rotten = check(anchor, files.contents);

      return rotten === null ? [] : [rotten];
    });
}

function linksOf(doc: Doc, exists: Set<string>): AnchorLink[] {
  return [...doc.content.matchAll(ANCHOR_LINK)]
    .filter((match) => !URL_SCHEME.test(match[1]))
    .map((match) => {
      const paths = candidates(doc.path, match[1]);

      return {
        doc: doc.path,
        link: `${match[1]}#L${match[2]}`,
        written: match[1],
        line: Number(match[2]),
        paths,
        target: paths.find((candidate) => exists.has(candidate)),
      };
    });
}

function check(
  anchor: AnchorLink,
  contents: Map<string, string>,
): RottenAnchor | null {
  const { doc, link, line, target } = anchor;

  if (target === undefined) {
    return {
      doc,
      link,
      target: anchor.paths[0] ?? anchor.written,
      reason: "missing file",
    };
  }
  const content = contents.get(target);
  const reason = content === undefined ? null : lineProblem(content, line);

  return reason ? { doc, link, target, reason } : null;
}

/** The repo paths a link may mean: dot-relative links are doc-relative; others are repo-root-relative first, doc-relative second. */
function candidates(doc: string, path: string): string[] {
  const docRelative = resolve(doc.split("/").slice(0, -1), path);
  const dotRelative = path.startsWith("./") || path.startsWith("../");
  const options = dotRelative
    ? [docRelative]
    : [resolve([], path), docRelative];

  return options.filter((option): option is string => option !== null);
}

/** The repo path, or null when the link climbs above the repository root. */
function resolve(base: string[], path: string): string | null {
  const parts = path
    .replace(/^\//, "")
    .split("/")
    .reduce<string[] | null>((acc, part) => {
      if (acc === null || part === "." || part === "") {
        return acc;
      }

      if (part === "..") {
        return acc.length === 0 ? null : acc.slice(0, -1);
      }

      return [...acc, part];
    }, base);

  return parts === null ? null : parts.join("/");
}

function lineProblem(
  content: string,
  line: number,
): "past end of file" | "blank line" | "comment line" | null {
  const lines = content.replace(/\n$/, "").split("\n");
  const text = line >= 1 && line <= lines.length ? lines[line - 1] : undefined;

  if (text === undefined) {
    return "past end of file";
  }

  if (text.trim() === "") {
    return "blank line";
  }

  return COMMENT_LINE.test(text) ? "comment line" : null;
}

/** One PR comment listing every rotten anchor. */
export function formatAnchorRotComment(rotten: RottenAnchor[]): string {
  return [
    "**Anchor rot:** these `#Lnn` links in the changed markdown do not land on a live line at the branch head.",
    "",
    ...rotten.map(
      (r) => `- \`${r.doc}\` → \`${r.link}\` (${r.target}): ${r.reason}`,
    ),
  ].join("\n");
}
