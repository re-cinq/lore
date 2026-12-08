// What Lore writes to a knowledge layer, in Lore's own shapes (specs/utopia-graph-mirror FR21.18): a spec, ADR or other markdown document, a source file's definitions, a test run with the lines each test covered, a commit, a memory and an episode. An issue, a pull request, a tag and a release are GitHub's entries (github-entries.ts). Nothing here says how a layer stores them.

import type { CodeSpan } from "./code-span.js";
import type { TaggedRunResult, TestDescriptor } from "./test-report.js";

/** A spec, an ADR, or any other markdown document of the repository. */
export type KnowledgeDocKind = "spec" | "adr" | "doc";

/** One markdown document at one commit: its statements, and the tests, source files and ADRs they link, are read from its content. */
export interface KnowledgeDocument {
  path: string;
  content: string;
  commit: string;
  /** ISO 8601 commit time, when the caller knows it: when the document's text was true, never one statement's. */
  commitTime?: string;
  kind: KnowledgeDocKind;
}

export type CodeDefinitionKind =
  "class" | "method" | "function" | "interface" | "type" | "enum";

/** A definition as the code ingest's parser reads it: bare-named at the top level, `Class.method` for a method of `container`. */
export interface CodeDefinition {
  name: string;
  kind: CodeDefinitionKind;
  exported: boolean;
  /** The content hash of the declaration line, null when the line is too short to anchor. */
  anchorHash: string | null;
  container?: string;
  extends: string[];
  implements: string[];
  startLine: number;
  endLine: number;
  calls: string[];
}

/** One named import: the name the file uses, the name the module exports, and the module path as written. */
export interface CodeImport {
  local: string;
  imported: string;
  fromPath: string;
}

/** One source file as its definitions and imports, never its text. */
export interface KnowledgeCodeFile {
  path: string;
  symbols: CodeDefinition[];
  imports: CodeImport[];
}

/** One test run: the tests, what each result covered, and what names a covered line or an anchored statement. */
export interface KnowledgeTestReport {
  tests: TestDescriptor[];
  results: TaggedRunResult[];
  /** The definitions of each covered file by path, as the code graph holds them: a covered range is named by the definition it ran, never by its lines. */
  definitions?: ReadonlyMap<string, readonly CodeSpan[]>;
  /** The markdown of each spec the descriptors anchor, by path, as it stood at the report's commit: a `path#ordinal` anchor names its statement by that statement's words there. An anchor into a spec not given, or past its last statement, links nothing rather than a statement it may not mean. */
  specs?: ReadonlyMap<string, string>;
}

/** One commit of the default branch. */
export interface KnowledgeCommit {
  sha: string;
  parents: string[];
  subject: string;
  body: string;
  author: string;
  /** RFC 3339: when the commit's facts became true. */
  authoredAt: string;
  /** The paths the commit added, modified, renamed or deleted. */
  files: string[];
}

/** A memory of an agent, of a repository or of the org. */
export interface KnowledgeMemory {
  agentId: string;
  key: string;
  value: string;
  createdAt: string;
  /** False once the memory is deleted, evicted or past its expiry: the layer drops it then. */
  live: boolean;
}

export interface KnowledgeEpisode {
  id: string;
  content: string;
  createdAt: string;
}
