import { createHash } from "node:crypto";
import { normalizeAnchorLine } from "../anchor-hash.js";
import { githubHost, githubUrls } from "../github-host.js";
import { stripCoverageLinks } from "../spec-link-strip.js";
// The names the mirror gives entities. Utopia resolves an entity by its lower-cased name, so every builder that names the same thing must name it here.

export function fileName(repo: string, path: string): string {
  return `${repo}:${path}`;
}

export function sectionName(doc: string, slug: string): string {
  return `${doc}#${slug}`;
}

/** A statement as its document segments it: where it stands among the document's statements, and its words. */
export interface StatementWords {
  ordinal: number;
  text: string;
}

/** Sets a statement's name apart from a section's: a heading slug holds only a-z, 0-9 and dashes, never a colon. */
const STATEMENT_MARK = "#s:";

/** Each statement's name by its ordinal, named by what survives a statement inserted above it: its FR label, else a short hash of its words; the n-th statement of one key in the document takes `-n`. Every builder that names the statements of one document names them from the whole document's statements here. */
export function statementNames(
  repo: string,
  path: string,
  statements: readonly StatementWords[],
): Map<number, string> {
  return new Map(
    [...statementKeys(statements)].map(([ordinal, key]) => [
      ordinal,
      statementName(repo, path, key),
    ]),
  );
}

/** Each statement's name and the id of the item that states it, by its ordinal: both carry the same key, so the item a statement is pushed in stays its own when a statement is inserted above it, and a re-push replaces its place. */
export function namedStatements(
  repo: string,
  path: string,
  statements: readonly StatementWords[],
): Map<number, { name: string; itemId: string }> {
  return new Map(
    [...statementKeys(statements)].map(([ordinal, key]) => [
      ordinal,
      {
        name: statementName(repo, path, key),
        itemId: statementItemId(path, key),
      },
    ]),
  );
}

function statementKeys(
  statements: readonly StatementWords[],
): Map<number, string> {
  const seen = new Map<string, number>();

  return new Map(
    statements.map((statement) => {
      const key = statementKeyOf(statement.text);
      const nth = (seen.get(key) ?? 0) + 1;

      seen.set(key, nth);

      return [statement.ordinal, nth === 1 ? key : `${key}-${nth}`];
    }),
  );
}

/** `stmt:<path>#s:<key>` with the key's dots as underscores, which no label or hash holds: a split item appends `.2`, `.3`, and `fr13.2` split must never read as `fr13.2.2`. */
function statementItemId(path: string, key: string): string {
  return `stmt:${path}#s:${key.replaceAll(".", "_")}`;
}

const POSITIONAL_ITEM = /^stmt:.+#\d+(?:\.\d+)?$/;

/** Whether a `stmt:` item id is the ordinal-keyed `stmt:<path>#0003` (or a split `.2` of one) that items were pushed under before 2026-11-26. */
export function isPositionalItemId(externalId: string): boolean {
  return POSITIONAL_ITEM.test(externalId);
}

/** `owner/repo:<path>#s:<key>`, the key from {@link statementNames}; only that builder names a statement. */
function statementName(repo: string, path: string, key: string): string {
  return `${fileName(repo, path)}${STATEMENT_MARK}${key}`;
}

/** The `FR13.2`, `**FR1.1a**`, `FR-001:` or `FR4.5.1.` a statement opens with, set off from its words by bold, a dash, a colon or a full stop; `FR14 carried two` mentions a label and is none. */
const FR_LABEL =
  /^(?:\*\*)?(FR-?\d+(?:\.\d+)*[a-z]?)(?::?\*\*|\s*[—–:]|\.(?:\s|$)|\s+-\s)/i;

/** The FR label lower-cased, else the first 8 hex of the sha256 of the words without their coverage links, lower-cased with everything but a-z and 0-9 removed: a test moving does not rename the statement linking it. */
export function statementKeyOf(text: string): string {
  return statementLabelOf(text) ?? textHashOf(text);
}

/** The FR label a statement opens with, lower-cased, as it names the statement; none for a statement without one. Two statements of one document with one label are told apart only by their order, so lint refuses a label repeated in one document. */
export function statementLabelOf(text: string): string | undefined {
  const label = FR_LABEL.exec(text.trim())?.[1];

  return label?.toLowerCase();
}

function textHashOf(text: string): string {
  return createHash("sha256")
    .update(normalizeAnchorLine(stripCoverageLinks(text)))
    .digest("hex")
    .slice(0, 8);
}

const STATEMENT_NAME = /^(.+)#s:[^#]+$/i;

const STATEMENT_KEY = /#s:([^#]+)$/i;

/** The document path of a statement's name without its repository, `<path>#s:<key>`; null for any other name. */
export function statementPathOf(localName: string): string | null {
  return STATEMENT_NAME.exec(localName)?.[1] ?? null;
}

/** The id of the `stmt:` item that states the statement `name` of the document at `path`, as {@link namedStatements} gives it: the key after the name's `#s:` lower-cased, as {@link statementKeyOf} keys it, whatever case Utopia answers the name in; null for a name with no `#s:` key. */
export function statementItemIdOf(path: string, name: string): string | null {
  const key = STATEMENT_KEY.exec(name)?.[1];

  return key ? statementItemId(path, key.toLowerCase()) : null;
}

/** Whether `name` names one of the statements of `<repo>:<path>`, ignoring case as Utopia does. */
export function isStatementOf(
  repo: string,
  path: string,
  name: string,
): boolean {
  const prefix = `${fileName(repo, path)}${STATEMENT_MARK}`;

  return name.toLowerCase().startsWith(prefix.toLowerCase());
}

/** A top-level definition in a source file, named by the symbol it defines. */
export function definitionName(
  repo: string,
  path: string,
  symbol: string,
): string {
  return `${fileName(repo, path)}#${symbol}`;
}

export function testName(repo: string, path: string, title: string): string {
  return `${fileName(repo, path)}::${title}`;
}

/** The default branch's tree, which GitHub resolves from `HEAD`: a link that names no commit stays the same from run to run, so an unchanged item re-pushes byte for byte and Utopia keeps no new version of it. */
export function blobUrl(repo: string, host: string = githubHost()): string {
  return `${githubUrls(host).web}/${repo}/blob/HEAD`;
}

/** A commit, a pull request and an issue are named as their GitHub page's path, so `<github host>/<name>` is each one's permalink and a pull request and an issue with one number stay apart. */
export function commitName(repo: string, sha: string): string {
  return `${repo}/commit/${sha}`;
}

export function pullRequestName(repo: string, number: number): string {
  return `${repo}/pull/${number}`;
}

export function issueName(repo: string, number: number): string {
  return `${repo}/issues/${number}`;
}

/** A release and a tag are named as their GitHub page's path too, so a release and a branch-like tag with one name stay apart. */
export function releaseName(repo: string, tag: string): string {
  return `${repo}/releases/tag/${tag}`;
}

export function tagName(repo: string, tag: string): string {
  return `${repo}/tree/${tag}`;
}

/** The lower-case, dash-joined words of a title, at most 60 characters, for the filename a Library lists a record under. */
export function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 60)
    .replace(/^-+|-+$/g, "");
}

/** `<id>-<slug of the title>.md`, the id alone when the title leaves no slug. */
export function markdownFilename(id: string, title: string): string {
  return `${[id, slug(title)].filter((part) => part !== "").join("-")}.md`;
}

export function githubPage(name: string, host: string = githubHost()): string {
  return `${githubUrls(host).web}/${name}`;
}

/** A person is named as their GitHub profile's path, so a commit's author and a pull request's author with one login are one entity. */
export function personName(login: string, host: string = githubHost()): string {
  return `${host}/${login}`;
}
