import { describe, it, expect } from "vitest";
import { createServer, type Server } from "node:http";
import type { Pool } from "pg";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { MirrorOutcome } from "@re-cinq/lore-shared/utopia/push-items.js";
import { backfillRepo, owedSweepOf } from "./utopia-backfill.js";
import type { DocBackfillFiles } from "./docs/backfill-docs.js";
import { docsToMirror } from "./docs/ingested-docs.js";
import type { MirroredDoc } from "./docs/mirror-doc.js";
import type {
  HeldFiles,
  VanishedFileDeps,
} from "./test-coverage/vanished-files.js";

const TREE = [
  "specs/a/spec.md",
  ".specify/memory/constitution.md",
  "specs/a/notes.txt",
  "adrs/ADR-001-auth.md",
  "docs/managing-secrets.md",
  "README.md",
];

describe("docsToMirror", () => {
  it("selects specs/ and .specify/ markdown as spec, adrs/ markdown as adr and docs/managing-secrets.md and README.md as doc without a manifest, skipping notes.txt", () => {
    expect(docsToMirror(TREE, null)).toEqual([
      { path: "specs/a/spec.md", kind: "spec" },
      { path: ".specify/memory/constitution.md", kind: "spec" },
      { path: "adrs/ADR-001-auth.md", kind: "adr" },
      { path: "docs/managing-secrets.md", kind: "doc" },
      { path: "README.md", kind: "doc" },
    ]);
  });

  it("selects only docs/managing-secrets.md as spec when .lore/ingest.yml declares a specs glob under docs, keeping the built-in adrs/ prefix and mirroring specs/a/spec.md, the constitution and README.md, which it no longer traces, as doc", () => {
    expect(docsToMirror(TREE, "specs:\n  - docs/**\n")).toEqual([
      { path: "docs/managing-secrets.md", kind: "spec" },
      { path: "adrs/ADR-001-auth.md", kind: "adr" },
      { path: "specs/a/spec.md", kind: "doc" },
      { path: ".specify/memory/constitution.md", kind: "doc" },
      { path: "README.md", kind: "doc" },
    ]);
  });

  it("mirrors CLAUDE.md, teams/platform/CLAUDE.md, the runbook and docs/specs/mirror.md as doc, leaving yaml, CODEOWNERS, code, graveyard and fixtures out", () => {
    const tree = [
      "CLAUDE.md",
      "teams/platform/CLAUDE.md",
      "runbooks/restore.md",
      "docs/specs/mirror.md",
      "charts/values.yaml",
      "CODEOWNERS",
      "src/index.ts",
      "graveyard/old.md",
      "tests/fixtures/sample.md",
    ];

    expect(docsToMirror(tree, null)).toEqual([
      { path: "CLAUDE.md", kind: "doc" },
      { path: "teams/platform/CLAUDE.md", kind: "doc" },
      { path: "runbooks/restore.md", kind: "doc" },
      { path: "docs/specs/mirror.md", kind: "doc" },
    ]);
  });
});

const HEAD = "abc123";

const filesAt = (tree: string[]): DocBackfillFiles => ({
  defaultBranch: async () => "main",
  headSha: async (branch) => (branch === "main" ? HEAD : "other"),
  tree: async (ref) => (ref === HEAD ? tree : []),
  read: async (path, ref) =>
    path.endsWith(".md") ? `# ${path} at ${ref}` : null,
  readStrict: async (path, ref) =>
    ref === HEAD && tree.includes(path) ? `# ${path} at ${ref}` : null,
});

const NO_HISTORY = {
  repo: "re-cinq/lore",
  history: { branchHistory: async () => [] },
  cursor: { read: async () => "head", write: async () => {} },
  mirror: async () => LANDED,
};

const NO_ACTIVITY = {
  repo: "re-cinq/lore",
  tracker: { trackerActivity: async () => [] },
  cursor: { read: async () => "2026-10-16T00:00:00Z", write: async () => {} },
  mirror: async () => LANDED,
};

const NO_RELEASES = {
  repo: "re-cinq/lore",
  published: { tags: async () => [], releases: async () => [] },
  mirror: async () => ({ ...LANDED, items: 0, created: 0, updated: 0 }),
};

const NO_MEMORY = {
  base: "re-cinq/lore",
  rows: async () => [],
  cursor: { read: async () => "41", write: async () => {} },
  push: async () => ({ action: "created" as const }),
};

const NOTHING_AFTER_41 = {
  from: "41",
  to: null,
  entries: 0,
  created: 0,
  updated: 0,
  unchanged: 0,
  failed: [],
};

const NOTHING_RELEASED = {
  tags: 0,
  releases: 0,
  created: 0,
  updated: 0,
  unchanged: 0,
  failed: [],
};

const NO_TRACKED = {
  from: "2026-10-16T00:00:00Z",
  to: null,
  entries: 0,
  created: 0,
  updated: 0,
  unchanged: 0,
  failed: [],
};

const NO_COMMITS = {
  branch: "main",
  from: "head",
  to: null,
  commits: 0,
  created: 0,
  updated: 0,
  unchanged: 0,
  failed: [],
};

const LANDED: MirrorOutcome = {
  items: 3,
  created: 2,
  updated: 1,
  unchanged: 0,
  failed: [],
};

const NOTHING_MIRRORED = {
  mirrored: async () => [],
  restore: async () => LANDED,
  forgetStatements: async () => {},
  unmirror: async () => LANDED,
};

describe("backfillRepo", () => {
  it("mirrors the two specs and the ADR of main's head abc123 at abc123, skips src/index.ts, and walks main's commits above the cursor and the issues and pull requests updated since its cursor and the tags and releases after them", async () => {
    const mirrored: MirroredDoc[] = [];
    const summary = await backfillRepo({
      memory: NO_MEMORY,
      files: filesAt([
        "specs/a/spec.md",
        "specs/b/spec.md",
        "adrs/ADR-001-auth.md",
        "src/index.ts",
      ]),
      mirror: async (doc) => {
        mirrored.push(doc);

        return LANDED;
      },
      vanished: NOTHING_MIRRORED,
      history: NO_HISTORY,
      tracker: NO_ACTIVITY,
      releases: NO_RELEASES,
    });

    expect({ summary, mirrored }).toEqual({
      summary: {
        commit: HEAD,
        documents: 3,
        created: 6,
        updated: 3,
        unchanged: 0,
        failed: [],
        commits: NO_COMMITS,
        tracker: NO_TRACKED,
        releases: NOTHING_RELEASED,
        memory: {
          memories: { ...NOTHING_AFTER_41, pass_complete: true },
          episodes: NOTHING_AFTER_41,
        },
      },
      mirrored: [
        {
          path: "specs/a/spec.md",
          kind: "spec",
          commit: HEAD,
          content: "# specs/a/spec.md at abc123",
        },
        {
          path: "specs/b/spec.md",
          kind: "spec",
          commit: HEAD,
          content: "# specs/b/spec.md at abc123",
        },
        {
          path: "adrs/ADR-001-auth.md",
          kind: "adr",
          commit: HEAD,
          content: "# adrs/ADR-001-auth.md at abc123",
        },
      ],
    });
  });

  it("names specs/b/spec.md, which Utopia refused, and adrs/ADR-001-auth.md, one of whose items failed, under failed while specs/a/spec.md lands", async () => {
    const outcomes: Record<string, () => MirrorOutcome> = {
      "specs/b/spec.md": () => {
        throw new Error("Utopia answered 422");
      },
      "adrs/ADR-001-auth.md": () => ({
        ...LANDED,
        created: 1,
        failed: ["stmt:adrs/ADR-001-auth.md#0001: Utopia answered 503"],
      }),
    };
    const summary = await backfillRepo({
      memory: NO_MEMORY,
      files: filesAt([
        "specs/a/spec.md",
        "specs/b/spec.md",
        "adrs/ADR-001-auth.md",
      ]),
      mirror: async ({ path }) => (outcomes[path] ?? (() => LANDED))(),
      vanished: NOTHING_MIRRORED,
      history: NO_HISTORY,
      tracker: NO_ACTIVITY,
      releases: NO_RELEASES,
    });

    expect(summary).toEqual({
      commit: HEAD,
      documents: 3,
      created: 3,
      updated: 2,
      unchanged: 0,
      failed: [
        "specs/b/spec.md: Utopia answered 422",
        "adrs/ADR-001-auth.md: 1 of 3 items failed: stmt:adrs/ADR-001-auth.md#0001: Utopia answered 503",
      ],
      commits: NO_COMMITS,
      tracker: NO_TRACKED,
      releases: NOTHING_RELEASED,
      memory: {
        memories: { ...NOTHING_AFTER_41, pass_complete: true },
        episodes: NOTHING_AFTER_41,
      },
    });
  });

  it("names the commit the walk stopped at under failed beside the documents, so the sweep and the script see it", async () => {
    const summary = await backfillRepo({
      memory: NO_MEMORY,
      files: filesAt(["specs/a/spec.md"]),
      mirror: async () => LANDED,
      vanished: NOTHING_MIRRORED,
      history: {
        ...NO_HISTORY,
        history: {
          branchHistory: async () => [
            {
              sha: "c1",
              parents: [],
              subject: "One",
              body: "",
              author: "a",
              authoredAt: "t",
              files: [],
            },
          ],
        },
        mirror: async () => {
          throw new Error("Utopia answered 503");
        },
      },
      tracker: NO_ACTIVITY,
      releases: NO_RELEASES,
    });

    expect({
      failed: summary.failed,
      commits: summary.commits?.failed,
    }).toEqual({
      failed: ["c1: Utopia answered 503"],
      commits: ["c1: Utopia answered 503"],
    });
  });

  it("unmirrors adrs/ADR-009-gone.md, which Lore recorded as mirrored before reading main's tree and the tree no longer holds, and names its failed tombstone", async () => {
    const reads: string[] = [];
    const files = filesAt(["specs/a/spec.md", "README.md"]);
    const summary = await backfillRepo({
      memory: NO_MEMORY,
      files: {
        ...files,
        tree: async (ref) => {
          reads.push(`tree ${ref}`);

          return files.tree(ref);
        },
      },
      mirror: async () => LANDED,
      vanished: {
        mirrored: async () => {
          reads.push("mirrored");

          return ["README.md", "adrs/ADR-009-gone.md", "specs/a/spec.md"];
        },
        restore: async () => LANDED,
        forgetStatements: async () => {},
        unmirror: async (path) => {
          reads.push(`unmirror ${path}`);

          return { ...LANDED, failed: [`doc:${path}: Utopia answered 503`] };
        },
      },
      history: NO_HISTORY,
      tracker: NO_ACTIVITY,
      releases: NO_RELEASES,
    });

    expect({ reads, failed: summary.failed }).toEqual({
      reads: ["mirrored", `tree ${HEAD}`, "unmirror adrs/ADR-009-gone.md"],
      failed: [
        "adrs/ADR-009-gone.md: 1 of 3 items failed: doc:adrs/ADR-009-gone.md: Utopia answered 503",
      ],
    });
  });

  it("keeps adrs/ADR-009-gone.md, which a push restored on main after the backfill read the tree, and unmirrors nothing", async () => {
    const unmirrored: string[] = [];
    const files = filesAt(["specs/a/spec.md"]);
    let heads = 0;
    const summary = await backfillRepo({
      memory: NO_MEMORY,
      files: {
        ...files,
        headSha: async () => (heads++ === 0 ? HEAD : "restored"),
        readStrict: async (path, ref) =>
          ref === "restored" ? `# ${path}` : files.readStrict(path, ref),
      },
      mirror: async () => LANDED,
      vanished: {
        mirrored: async () => ["adrs/ADR-009-gone.md", "specs/a/spec.md"],
        restore: async () => LANDED,
        forgetStatements: async () => {},
        unmirror: async (path) => {
          unmirrored.push(path);

          return LANDED;
        },
      },
      history: NO_HISTORY,
      tracker: NO_ACTIVITY,
      releases: NO_RELEASES,
    });

    expect({ unmirrored, failed: summary.failed }).toEqual({
      unmirrored: [],
      failed: [],
    });
  });

  it("mirrors adrs/ADR-009-gone.md again at restored after its tombstone, when a push restored it on main between the check and the tombstone", async () => {
    const steps: string[] = [];
    const files = filesAt(["specs/a/spec.md"]);
    let heads = 0;

    await backfillRepo({
      memory: NO_MEMORY,
      files: {
        ...files,
        headSha: async () => (heads++ < 2 ? HEAD : "restored"),
        readStrict: async (path, ref) =>
          ref === "restored" ? `# ${path}` : files.readStrict(path, ref),
      },
      mirror: async (doc) => {
        steps.push(`mirror ${doc.path} at ${doc.commit}`);

        return LANDED;
      },
      vanished: {
        mirrored: async () => ["adrs/ADR-009-gone.md", "specs/a/spec.md"],
        forgetStatements: async () => {},
        unmirror: async (path) => {
          steps.push(`unmirror ${path}`);

          return LANDED;
        },
        restore: async (doc) => {
          steps.push(`restore ${doc.path} at ${doc.commit}`);

          return LANDED;
        },
      },
      history: NO_HISTORY,
      tracker: NO_ACTIVITY,
      releases: NO_RELEASES,
    });

    expect(steps.slice(1)).toEqual([
      "unmirror adrs/ADR-009-gone.md",
      "restore adrs/ADR-009-gone.md at restored",
    ]);
  });

  it("restores adrs/ADR-009-gone.md with its statements when the head holds it again after a tombstone whose sweep failed, and still names that failure", async () => {
    const restored: string[] = [];
    const files = filesAt(["specs/a/spec.md"]);
    let heads = 0;
    const summary = await backfillRepo({
      memory: NO_MEMORY,
      files: {
        ...files,
        headSha: async () => (heads++ < 2 ? HEAD : "restored"),
        readStrict: async (path, ref) =>
          ref === "restored" ? `# ${path}` : files.readStrict(path, ref),
      },
      mirror: async () => LANDED,
      vanished: {
        mirrored: async () => ["adrs/ADR-009-gone.md", "specs/a/spec.md"],
        forgetStatements: async () => {},
        unmirror: async () => {
          throw new Error("sweep: Utopia answered 503");
        },
        restore: async (doc) => {
          restored.push(`${doc.path} at ${doc.commit}`);

          return LANDED;
        },
      },
      history: NO_HISTORY,
      tracker: NO_ACTIVITY,
      releases: NO_RELEASES,
    });

    expect({ restored, failed: summary.failed }).toEqual({
      restored: ["adrs/ADR-009-gone.md at restored"],
      failed: ["adrs/ADR-009-gone.md: sweep: Utopia answered 503"],
    });
  });

  it("restores adrs/ADR-009-gone.md from newer when main moved on from restored to newer, through a push that kept the file, before the push", async () => {
    const restored: string[] = [];
    const files = filesAt(["specs/a/spec.md"]);
    const heads = [HEAD, HEAD, "restored", "newer"];

    await backfillRepo({
      memory: NO_MEMORY,
      files: {
        ...files,
        headSha: async () => heads.shift() ?? "newer",
        readStrict: async (path, ref) =>
          ref === HEAD ? files.readStrict(path, ref) : `# ${path} at ${ref}`,
      },
      mirror: async () => LANDED,
      vanished: {
        mirrored: async () => ["adrs/ADR-009-gone.md", "specs/a/spec.md"],
        unmirror: async () => LANDED,
        forgetStatements: async () => {},
        restore: async (doc) => {
          restored.push(`${doc.path} at ${doc.commit}`);

          return LANDED;
        },
      },
      history: NO_HISTORY,
      tracker: NO_ACTIVITY,
      releases: NO_RELEASES,
    });

    expect(restored).toEqual(["adrs/ADR-009-gone.md at newer"]);
  });

  it("clears the statement ids of adrs/ADR-009-gone.md and names the failure when reading it again after its tombstone fails", async () => {
    const forgotten: string[] = [];
    const files = filesAt(["specs/a/spec.md"]);
    let heads = 0;
    const summary = await backfillRepo({
      memory: NO_MEMORY,
      files: {
        ...files,
        headSha: async () => (heads++ < 2 ? HEAD : "restored"),
        readStrict: async (path, ref) =>
          ref === "restored"
            ? Promise.reject(new Error("GitHub answered 502"))
            : files.readStrict(path, ref),
      },
      mirror: async () => LANDED,
      vanished: {
        mirrored: async () => ["adrs/ADR-009-gone.md", "specs/a/spec.md"],
        unmirror: async () => LANDED,
        forgetStatements: async (path) => void forgotten.push(path),
        restore: async () => LANDED,
      },
      history: NO_HISTORY,
      tracker: NO_ACTIVITY,
      releases: NO_RELEASES,
    });

    expect({ forgotten, failed: summary.failed }).toEqual({
      forgotten: ["adrs/ADR-009-gone.md"],
      failed: ["adrs/ADR-009-gone.md: GitHub answered 502"],
    });
  });

  it("does not mirror adrs/ADR-009-gone.md again from restored when main moved on to newer before the push, so a newer ingest's text is not overwritten", async () => {
    const mirrored: string[] = [];
    const files = filesAt(["specs/a/spec.md"]);
    const heads = [HEAD, HEAD, "restored", "newer"];

    await backfillRepo({
      memory: NO_MEMORY,
      files: {
        ...files,
        headSha: async () => heads.shift() ?? "newer",
        readStrict: async (path, ref) =>
          ref === "restored" ? `# ${path}` : files.readStrict(path, ref),
      },
      mirror: async (doc) => {
        mirrored.push(`${doc.path} at ${doc.commit}`);

        return LANDED;
      },
      vanished: {
        mirrored: async () => ["adrs/ADR-009-gone.md", "specs/a/spec.md"],
        forgetStatements: async () => {},
        unmirror: async () => LANDED,
        restore: async (doc) => {
          mirrored.push(`${doc.path} at ${doc.commit}`);

          return LANDED;
        },
      },
      history: NO_HISTORY,
      tracker: NO_ACTIVITY,
      releases: NO_RELEASES,
    });

    expect(mirrored).toEqual([`specs/a/spec.md at ${HEAD}`]);
  });

  it("sweeps once more for the sweep a failed one left owed and names its failure under sweep", async () => {
    const summary = await backfillRepo({
      memory: NO_MEMORY,
      files: filesAt(["specs/a/spec.md"]),
      mirror: async () => LANDED,
      vanished: {
        ...NOTHING_MIRRORED,
        sweepOwed: async () => {
          throw new Error("Utopia answered 503");
        },
      },
      history: NO_HISTORY,
      tracker: NO_ACTIVITY,
      releases: NO_RELEASES,
    });

    expect(summary.failed).toEqual(["sweep: Utopia answered 503"]);
  });

  it("keeps adrs/ADR-009-gone.md and names it under failed when main cannot be read right before its tombstone", async () => {
    const unmirrored: string[] = [];
    const summary = await backfillRepo({
      memory: NO_MEMORY,
      files: {
        ...filesAt(["specs/a/spec.md"]),
        readStrict: async () => {
          throw new Error("GitHub answered 502");
        },
      },
      mirror: async () => LANDED,
      vanished: {
        mirrored: async () => ["adrs/ADR-009-gone.md", "specs/a/spec.md"],
        restore: async () => LANDED,
        forgetStatements: async () => {},
        unmirror: async (path) => {
          unmirrored.push(path);

          return LANDED;
        },
      },
      history: NO_HISTORY,
      tracker: NO_ACTIVITY,
      releases: NO_RELEASES,
    });

    expect({ unmirrored, failed: summary.failed }).toEqual({
      unmirrored: [],
      failed: ["adrs/ADR-009-gone.md: GitHub answered 502"],
    });
  });

  it("names the issue or pull request the tracker walk stopped at under failed beside the documents", async () => {
    const summary = await backfillRepo({
      memory: NO_MEMORY,
      files: filesAt(["specs/a/spec.md"]),
      mirror: async () => LANDED,
      vanished: NOTHING_MIRRORED,
      history: NO_HISTORY,
      tracker: {
        ...NO_ACTIVITY,
        tracker: {
          trackerActivity: async () => [
            {
              kind: "pull",
              number: 6,
              title: "Six",
              body: "",
              author: "gedaiu",
              labels: [],
              openedAt: "t",
              closedAt: null,
              mergedAt: null,
              updatedAt: "u",
            },
          ],
        },
        mirror: async () => {
          throw new Error("Utopia answered 503");
        },
      },
      releases: NO_RELEASES,
    });

    expect({
      failed: summary.failed,
      tracker: summary.tracker?.failed,
    }).toEqual({
      failed: ["pull:6: Utopia answered 503"],
      tracker: ["pull:6: Utopia answered 503"],
    });
  });

  it("names the tag Utopia refused under failed beside the documents", async () => {
    const summary = await backfillRepo({
      memory: NO_MEMORY,
      files: filesAt(["specs/a/spec.md"]),
      mirror: async () => LANDED,
      vanished: NOTHING_MIRRORED,
      history: NO_HISTORY,
      tracker: NO_ACTIVITY,
      releases: {
        ...NO_RELEASES,
        mirror: async () => ({
          ...LANDED,
          failed: ["tag:v1.1.0: Utopia answered 503"],
        }),
      },
    });

    expect({
      failed: summary.failed,
      releases: summary.releases?.failed,
    }).toEqual({
      failed: ["tag:v1.1.0: Utopia answered 503"],
      releases: ["tag:v1.1.0: Utopia answered 503"],
    });
  });

  it("walks the memories and episodes above their cursors and names episode:e7, which Utopia refused, under failed beside the documents", async () => {
    const summary = await backfillRepo({
      memory: {
        ...NO_MEMORY,
        rows: async (kind) =>
          kind === "episodes"
            ? [
                {
                  cursor: "2026-10-19T09:00:00+00:00|e7",
                  document: {
                    external_id: "episode:e7",
                    filename: "episode-e7",
                    content: "x",
                  },
                },
              ]
            : [],
        push: async () => {
          throw new Error("Utopia answered 503");
        },
      },
      files: filesAt(["specs/a/spec.md"]),
      mirror: async () => LANDED,
      vanished: NOTHING_MIRRORED,
      history: NO_HISTORY,
      tracker: NO_ACTIVITY,
      releases: NO_RELEASES,
    });

    expect({
      failed: summary.failed,
      episodes: summary.memory?.episodes.failed,
    }).toEqual({
      failed: ["episode:e7: Utopia answered 503"],
      episodes: ["episode:e7: Utopia answered 503"],
    });
  });
});

const MAIN_TREE = [
  "specs/a/spec.md",
  "src/kept.ts",
  "dist/app.js",
  "src/kept.test.ts",
];

const HELD_FILES: HeldFiles = {
  code: ["dist/app.js", "src/gone.ts", "src/kept.ts"],
  tests: ["src/gone.test.ts", "src/kept.test.ts"],
  pendingTests: [],
};

const ledgerHolding = (held: HeldFiles, steps: string[]): VanishedFileDeps => ({
  repo: "re-cinq/lore",
  held: async () => {
    steps.push("held");

    return held;
  },
  unmirrorCode: async (path) => {
    steps.push(`unmirror code:${path}`);
  },
  restoreCode: async (path, content) => {
    steps.push(`restore code:${path} from ${content}`);
  },
  unmirrorTest: async (path) => {
    steps.push(`unmirror test:${path}`);
  },
  restoreTest: async (path) => {
    steps.push(`restore test:${path}`);
  },
});

const backfillWith = (
  files: DocBackfillFiles,
  vanishedFiles: VanishedFileDeps,
) =>
  backfillRepo({
    memory: NO_MEMORY,
    files,
    mirror: async () => LANDED,
    vanished: NOTHING_MIRRORED,
    vanishedFiles,
    history: NO_HISTORY,
    tracker: NO_ACTIVITY,
    releases: NO_RELEASES,
  });

const tombstonesIn = (steps: string[]) =>
  steps.filter((step) => /^(unmirror|restore) /.test(step));

describe("backfillRepo for the source and test files the ledger holds", () => {
  it("tombstones code:src/gone.ts and test:src/gone.test.ts, which the ledger held before main's tree was read, and keeps src/kept.ts, src/kept.test.ts and dist/app.js, which the tree still has though the code selection leaves it out", async () => {
    const steps: string[] = [];
    const files = filesAt(MAIN_TREE);
    const summary = await backfillWith(
      {
        ...files,
        tree: async (ref) => {
          steps.push(`tree ${ref}`);

          return files.tree(ref);
        },
      },
      ledgerHolding(HELD_FILES, steps),
    );

    expect({ steps, failed: summary.failed }).toEqual({
      steps: [
        "held",
        `tree ${HEAD}`,
        "unmirror code:src/gone.ts",
        "unmirror test:src/gone.test.ts",
      ],
      failed: [],
    });
  });

  it("tombstones no source or test file and retries no owed tombstone when 3 of the 4 files of each kind the ledger holds are missing from main's tree", async () => {
    const steps: string[] = [];

    await backfillWith(
      filesAt(["specs/a/spec.md", "src/d.ts", "src/d.test.ts"]),
      ledgerHolding(
        {
          code: ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"],
          tests: [
            "src/a.test.ts",
            "src/b.test.ts",
            "src/c.test.ts",
            "src/d.test.ts",
          ],
          pendingTests: ["src/owed.test.ts"],
        },
        steps,
      ),
    );

    expect(tombstonesIn(steps)).toEqual([]);
  });

  it("tombstones nothing and retries no owed tombstone when main's tree is empty", async () => {
    const steps: string[] = [];

    await backfillWith(
      filesAt([]),
      ledgerHolding(
        {
          code: ["src/gone.ts"],
          tests: [],
          pendingTests: ["src/owed.test.ts"],
        },
        steps,
      ),
    );

    expect(tombstonesIn(steps)).toEqual([]);
  });

  it("tombstones no file when main's tree read fails, as a truncated one does", async () => {
    const steps: string[] = [];
    const backfill = backfillWith(
      {
        ...filesAt(MAIN_TREE),
        tree: async () => {
          throw new Error("Recursive tree fetch was truncated by GitHub");
        },
      },
      ledgerHolding(HELD_FILES, steps),
    );

    await expect(backfill).rejects.toThrow("truncated");
    expect(tombstonesIn(steps)).toEqual([]);
  });

  it("retries the owed tombstone of src/owed.test.ts, which main's tree does not hold, but not of src/back.test.ts, which it holds again and is not looked up for at the head", async () => {
    const steps: string[] = [];
    const files = filesAt([...MAIN_TREE, "src/back.test.ts"]);

    await backfillWith(
      {
        ...files,
        readStrict: async (path, ref) => {
          steps.push(`read ${path}`);

          return files.readStrict(path, ref);
        },
      },
      ledgerHolding(
        {
          code: [],
          tests: [],
          pendingTests: ["src/back.test.ts", "src/owed.test.ts"],
        },
        steps,
      ),
    );

    expect(steps.filter((step) => /^(read|unmirror) /.test(step))).toEqual([
      "read src/owed.test.ts",
      "unmirror test:src/owed.test.ts",
      "read src/owed.test.ts",
    ]);
  });

  it("keeps code:src/gone.ts and test:src/gone.test.ts, which a push restored on main after the backfill read the tree", async () => {
    const steps: string[] = [];
    const files = filesAt(MAIN_TREE);
    let heads = 0;

    await backfillWith(
      {
        ...files,
        headSha: async () => (heads++ === 0 ? HEAD : "restored"),
        readStrict: async (path, ref) =>
          ref === "restored" ? `# ${path}` : files.readStrict(path, ref),
      },
      ledgerHolding(HELD_FILES, steps),
    );

    expect(tombstonesIn(steps)).toEqual([]);
  });

  it("mirrors code:src/gone.ts again from its text at restored after its tombstone, when a push restored it on main between the check and the tombstone", async () => {
    const steps: string[] = [];
    const files = filesAt(MAIN_TREE);

    await backfillWith(
      {
        ...files,
        headSha: async () =>
          tombstonesIn(steps).length > 0 ? "restored" : HEAD,
        readStrict: async (path, ref) =>
          ref === "restored"
            ? `${path} at ${ref}`
            : files.readStrict(path, ref),
      },
      ledgerHolding({ ...HELD_FILES, tests: [] }, steps),
    );

    expect(tombstonesIn(steps)).toEqual([
      "unmirror code:src/gone.ts",
      "restore code:src/gone.ts from src/gone.ts at restored",
    ]);
  });

  it("pushes the tests of test:src/gone.test.ts again from the latest stored report when a push restored it on main right after its tombstone", async () => {
    const steps: string[] = [];
    const files = filesAt(MAIN_TREE);

    await backfillWith(
      {
        ...files,
        headSha: async () =>
          tombstonesIn(steps).length > 0 ? "restored" : HEAD,
        readStrict: async (path, ref) =>
          ref === "restored" ? `# ${path}` : files.readStrict(path, ref),
      },
      ledgerHolding({ ...HELD_FILES, code: [] }, steps),
    );

    expect(tombstonesIn(steps)).toEqual([
      "unmirror test:src/gone.test.ts",
      "restore test:src/gone.test.ts",
    ]);
  });

  it("mirrors code:src/gone.ts again from restored when its tombstone throws after a push restored it, and still names the tombstone's failure", async () => {
    const steps: string[] = [];
    const files = filesAt(MAIN_TREE);
    const ledger = ledgerHolding({ ...HELD_FILES, tests: [] }, steps);
    const summary = await backfillWith(
      {
        ...files,
        headSha: async () =>
          tombstonesIn(steps).length > 0 ? "restored" : HEAD,
        readStrict: async (path, ref) =>
          ref === "restored"
            ? `${path} at ${ref}`
            : files.readStrict(path, ref),
      },
      {
        ...ledger,
        unmirrorCode: async (path) => {
          await ledger.unmirrorCode(path);
          throw new Error("Utopia answered 503");
        },
      },
    );

    expect({ steps: tombstonesIn(steps), failed: summary.failed }).toEqual({
      steps: [
        "unmirror code:src/gone.ts",
        "restore code:src/gone.ts from src/gone.ts at restored",
      ],
      failed: ["code:src/gone.ts: Utopia answered 503"],
    });
  });

  it("keeps code:src/gone.ts when the default branch became trunk during the backfill and trunk holds it, as each look-up reads the default branch anew", async () => {
    const steps: string[] = [];
    const files = filesAt(MAIN_TREE);
    let branches = 0;

    await backfillWith(
      {
        ...files,
        defaultBranch: async () => (branches++ === 0 ? "main" : "trunk"),
        headSha: async (branch) => (branch === "trunk" ? "trunk-head" : HEAD),
        readStrict: async (path, ref) =>
          ref === "trunk-head" ? `# ${path}` : files.readStrict(path, ref),
      },
      ledgerHolding({ ...HELD_FILES, tests: [] }, steps),
    );

    expect(tombstonesIn(steps)).toEqual([]);
  });

  it("names code:src/gone.ts under failed when its tombstone fails", async () => {
    const steps: string[] = [];
    const summary = await backfillWith(filesAt(MAIN_TREE), {
      ...ledgerHolding({ ...HELD_FILES, tests: [] }, steps),
      unmirrorCode: async () => {
        throw new Error("Utopia answered 503");
      },
    });

    expect(summary.failed).toEqual(["code:src/gone.ts: Utopia answered 503"]);
  });

  it("tombstones no file and names files under failed when the ledger cannot be read", async () => {
    const steps: string[] = [];
    const summary = await backfillWith(filesAt(MAIN_TREE), {
      ...ledgerHolding(HELD_FILES, steps),
      held: async () => {
        throw new Error("connection refused");
      },
    });

    expect({ steps, failed: summary.failed }).toEqual({
      steps: [],
      failed: ["files: connection refused"],
    });
  });
});

function ledgerWithOwedSweep(forgotten: unknown[][]): Pool {
  return {
    query: async (sql: string, params: unknown[] = []) => {
      if (/^UPDATE lore\.utopia_pushed_items/.test(sql)) {
        forgotten.push(params);
      }

      if (/SELECT external_ids FROM lore\.utopia_pushed_items/.test(sql)) {
        return { rows: [{ external_ids: ["owed:g1"] }] };
      }

      return {
        rows:
          /lore\.utopia_kind_sources/.test(sql) && params[1] === "test-coverage"
            ? [{ id: "src-cov", kbId: "kb-1" }]
            : [],
      };
    },
  } as unknown as Pool;
}

async function utopiaAt(
  seen: string[],
): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.setHeader("content-type", "application/json");
    res.end("{}");
  });

  await new Promise<void>((listening) =>
    server.listen(0, "127.0.0.1", listening),
  );
  const address = server.address();

  enforceTrue(
    address !== null && typeof address !== "string",
    Error,
    "no server address",
  );

  return {
    server,
    url: `http://127.0.0.1:${(address as { port: number }).port}`,
  };
}

describe("owedSweepOf", () => {
  it("sweeps re-cinq/lore's test-coverage source src-cov, the only one it has, with no workspace set and no source created, then forgets the owed generation", async () => {
    const seen: string[] = [];
    const forgotten: unknown[][] = [];
    const utopia = await utopiaAt(seen);

    await owedSweepOf(ledgerWithOwedSweep(forgotten), "re-cinq/lore", {
      UTOPIA_API_URL: utopia.url,
      UTOPIA_TOKEN: "utp_pat_lore",
    })();
    await new Promise<void>((closed) => utopia.server.close(() => closed()));

    expect({ seen, forgotten }).toEqual({
      seen: ["POST /api/v1/kbs/kb-1/sources/src-cov/missing/cleanup"],
      forgotten: [["re-cinq/lore", "sweep:docs", "owed:g1"]],
    });
  });
});

it("reports the unreadable head of a vanished source file as a backfill failure and keeps the file", async () => {
  const steps: string[] = [];
  const files = filesAt(MAIN_TREE);
  const summary = await backfillWith(
    {
      ...files,
      readStrict: async (path, commit) => {
        enforceTrue(path !== "src/gone.ts", Error, "GitHub head read failed");

        return files.readStrict(path, commit);
      },
    },
    ledgerHolding({ ...HELD_FILES, tests: [] }, steps),
  );

  expect({ tombstones: tombstonesIn(steps), failed: summary.failed }).toEqual({
    tombstones: [],
    failed: ["code:src/gone.ts: GitHub head read failed"],
  });
});
