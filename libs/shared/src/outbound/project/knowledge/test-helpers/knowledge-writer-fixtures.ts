// The entries the knowledge layer's write cases write (specs/utopia-graph-mirror FR21.18): one of every type Lore writes to a repository, their keys, and the removals of four of them.

import type { KnowledgeScope } from "../knowledge-port.js";
import type { KnowledgeEntry, KnowledgeRemoval } from "../knowledge-write.js";
import type {
  KnowledgeCodeFile,
  KnowledgeTestReport,
} from "../../../../domain/knowledge-items.js";

export const REPO: KnowledgeScope = { repo: "re-cinq/lore" };
export const ORG: KnowledgeScope = { org: true };

/** One entry of every type Lore writes to a repository. */
export const EVERY_REPO_ENTRY: readonly KnowledgeEntry[] = [
  {
    type: "document",
    document: {
      path: "specs/mirror/spec.md",
      content:
        "# Mirror\n\n## Requirements\n\n- FR1 — The mirror pushes every spec.\n",
      commit: "c0ffee0000000000000000000000000000000000",
      commitTime: "2026-12-01T10:00:00Z",
      kind: "spec",
    },
  },
  {
    type: "code_file",
    file: {
      path: "src/runner.ts",
      symbols: [
        {
          name: "run",
          kind: "function",
          exported: true,
          anchorHash: "a1b2c3d4",
          extends: [],
          implements: [],
          startLine: 3,
          endLine: 9,
          calls: [],
        },
      ],
      imports: [],
    },
  },
  {
    type: "test_report",
    report: {
      tests: [
        {
          id: "a1",
          name: "runs once",
          file: "src/runner.test.ts",
          startLine: 4,
        },
        { id: "b1", name: "parses", file: "src/parse.test.ts", startLine: 7 },
      ],
      results: [
        {
          id: "a1",
          passed: true,
          covered: [{ file: "src/runner.ts", startLine: 3, endLine: 9 }],
        },
        { id: "b1", passed: false, covered: [] },
      ],
    },
  },
  {
    type: "commit",
    commit: {
      sha: "abc1230000000000000000000000000000000000",
      parents: ["0001110000000000000000000000000000000000"],
      subject: "Mirror the runner (#12)",
      body: "Closes #7",
      author: "octocat",
      authoredAt: "2026-12-02T09:00:00Z",
      files: ["src/runner.ts"],
    },
  },
  {
    type: "tracked",
    entry: {
      kind: "issue",
      number: 7,
      title: "Mirror the runner",
      body: "The runner is not mirrored.",
      author: "octocat",
      labels: ["mirror"],
      openedAt: "2026-11-30T08:00:00Z",
      closedAt: null,
      mergedAt: null,
      updatedAt: "2026-12-02T09:00:00Z",
    },
  },
  {
    type: "tracked",
    entry: {
      kind: "pull",
      number: 12,
      title: "Mirror the runner",
      body: "Closes #7",
      author: "octocat",
      labels: [],
      openedAt: "2026-12-01T08:00:00Z",
      closedAt: "2026-12-02T09:00:00Z",
      mergedAt: "2026-12-02T09:00:00Z",
      updatedAt: "2026-12-02T09:00:00Z",
    },
  },
  {
    type: "tag",
    tag: { name: "v1.2.0", sha: "abc1230000000000000000000000000000000000" },
  },
  {
    type: "release",
    release: {
      tag: "v1.2.0",
      name: "",
      body: "Mirrors the runner.",
      author: "octocat",
      publishedAt: "2026-12-02T10:00:00Z",
    },
  },
  {
    type: "memory",
    memory: {
      agentId: "claude",
      key: "runner",
      value: "The runner is mirrored.",
      createdAt: "2026-12-02T11:00:00Z",
      live: true,
    },
  },
  {
    type: "episode",
    episode: {
      id: "ep-1",
      content: "Mirrored the runner.",
      createdAt: "2026-12-02T11:30:00Z",
    },
  },
];

export const EVERY_REPO_KEY = [
  "doc:specs/mirror/spec.md",
  "code:src/runner.ts",
  "test:src/runner.test.ts",
  "test:src/parse.test.ts",
  "commit:abc1230000000000000000000000000000000000",
  "issue:7",
  "pull:12",
  "tag:v1.2.0",
  "release:v1.2.0",
  "memory:claude/runner",
  "episode:ep-1",
];

export const REMOVALS: readonly KnowledgeRemoval[] = [
  { type: "document", path: "specs/mirror/spec.md" },
  { type: "code_file", path: "src/runner.ts" },
  { type: "test_file", path: "src/runner.test.ts" },
  { type: "memory", agentId: "claude", key: "runner" },
];

/** The entries of {@link EVERY_REPO_ENTRY} of the types named, in its order. */
export function entriesOf(
  types: readonly KnowledgeEntry["type"][],
): KnowledgeEntry[] {
  return EVERY_REPO_ENTRY.filter((entry) => types.includes(entry.type));
}

/** The report of {@link EVERY_REPO_ENTRY} with every test passed. */
export function everyTestPassed(): KnowledgeEntry {
  const [first] = entriesOf(["test_report"]);
  const { tests, results } = (first as { report: KnowledgeTestReport }).report;

  return {
    type: "test_report",
    report: {
      tests,
      results: results.map((result) => ({ ...result, passed: true })),
    },
  };
}

/** Issue 7 of {@link EVERY_REPO_ENTRY}, now closed, its title and body as they were. */
export function issueSevenClosed(): KnowledgeEntry {
  const [issue] = entriesOf(["tracked"]);
  const { entry } = issue as Extract<KnowledgeEntry, { type: "tracked" }>;

  return {
    type: "tracked",
    entry: {
      ...entry,
      closedAt: "2026-12-03T09:00:00Z",
      updatedAt: "2026-12-03T09:00:00Z",
    },
  };
}

/** src/runner.ts of {@link EVERY_REPO_ENTRY}, now importing `parse` from ./parse.js. */
export function runnerImportingParse(): KnowledgeEntry {
  const [runner] = entriesOf(["code_file"]);
  const { file } = runner as { file: KnowledgeCodeFile };

  return {
    type: "code_file",
    file: {
      ...file,
      imports: [{ local: "parse", imported: "parse", fromPath: "./parse.js" }],
    },
  };
}
