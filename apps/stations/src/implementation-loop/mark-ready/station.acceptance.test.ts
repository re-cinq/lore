import type { Brief, Tools } from "@re-cinq/floor-station";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCoordinates } from "../../test-helpers/brief.fixtures.js";
import { markReadyHandle } from "./station.js";

const PR_URL = "https://github.com/re-cinq/app/pull/42";
const HEAD_SHA = "sha-head-42";
const BRANCH = "lore/implementation-loop/issue-77";
const VALID_REFS = new Set([HEAD_SHA, BRANCH]);

const WRITTEN = {
  pr_body: "blob-body",
  pr_title: "Export the report as CSV",
  issue_number: "77",
  issue_coverage: "full",
};

const SECTIONED =
  "## Why\n\nThe report had no export.\n\n## What Changed\n\nA CSV button.\n\n## Testing\n\nAE-09 covers it.";

const ROTTEN_SPEC = [
  "# Auth",
  "",
  "- Valid doc-relative ([validated by valid doc](../../src/valid.ts#L2))",
  "- Valid repo-relative ([validated by valid root](config/valid.yaml#L2))",
  "- Missing file ([missing](../../src/missing.ts#L4))",
  "- Past EOF ([past eof](src/short.ts#L9))",
  "- Blank line ([blank](../../src/blanked.ts#L2))",
  "- Code comment ([code comment](../../src/commented.ts#L1))",
  "- YAML comment ([yaml comment](config/commented.yaml#L3))",
].join("\n");

const CLEAN_SPEC = [
  "# Clean",
  "",
  "- Valid doc-relative ([validated by valid doc](../../src/valid.ts#L2))",
  "- Valid repo-relative ([validated by valid root](config/valid.yaml#L2))",
].join("\n");

const BRANCH_FILES: Record<string, string> = {
  "specs/auth/spec.md": ROTTEN_SPEC,
  "specs/clean/spec.md": CLEAN_SPEC,
  "src/valid.ts": ["// valid helper", "export const VALID = true;", ""].join(
    "\n",
  ),
  "config/valid.yaml": ["# yaml config", "enabled: true", ""].join("\n"),
  "src/short.ts": [
    "export const first = 1;",
    "export const second = 2;",
    "",
  ].join("\n"),
  "src/blanked.ts": [
    "export const before = 1;",
    "",
    "export const after = 2;",
    "",
  ].join("\n"),
  "src/commented.ts": [
    "// commented out line",
    "export const active = true;",
    "",
  ].join("\n"),
  "config/commented.yaml": [
    "root:",
    "  enabled: true",
    "  # disabled: false",
    "",
  ].join("\n"),
  "src/ignored.ts": [
    "// specs/missing.md#L99",
    "export const ok = 1;",
    "",
  ].join("\n"),
};

describe("loop-mark-ready anchor-rot check acceptance", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("posts one PR comment listing every rotten anchor across doc-relative and repo-root-relative links while still taking the PR out of draft", async () => {
    const { handle, comments, readyCalls } = scene({
      changedFiles: ["specs/auth/spec.md", "src/ignored.ts"],
    });

    const report = await handle(brief(WRITTEN), tools(SECTIONED));
    const commentBody = comments[0]?.body ?? "";
    const missingTargets = [
      "missing.ts",
      "short.ts",
      "blanked.ts",
      "commented.ts",
      "commented.yaml",
    ].filter((name) => !commentBody.includes(name));
    const cleanTargets = ["valid.ts", "valid.yaml"].filter((name) =>
      commentBody.includes(name),
    );

    expect({
      outcome: report.outcome,
      readyCalls,
      commentedPrs: comments.map((comment) => comment.number),
      missingTargets,
      cleanTargets,
    }).toEqual({
      outcome: "success",
      readyCalls: [42],
      commentedPrs: [42],
      missingTargets: [],
      cleanTargets: [],
    });
  });

  it("resolves clean doc-relative and repo-root-relative anchors against the branch head and posts no comment", async () => {
    const { handle, comments, readyCalls, readAtHead } = scene({
      changedFiles: ["specs/clean/spec.md", "src/ignored.ts"],
    });

    const report = await handle(brief(WRITTEN), tools(SECTIONED));
    const expectedReads = [
      "specs/clean/spec.md",
      "src/valid.ts",
      "config/valid.yaml",
    ].filter((path) => readAtHead.includes(path));

    expect({
      outcome: report.outcome,
      readyCalls,
      comments,
      expectedReads,
      ignoredRead: readAtHead.includes("src/ignored.ts"),
    }).toEqual({
      outcome: "success",
      readyCalls: [42],
      comments: [],
      expectedReads: [
        "specs/clean/spec.md",
        "src/valid.ts",
        "config/valid.yaml",
      ],
      ignoredRead: false,
    });
  });

  it("reads a link target once when 200 links point at it", async () => {
    const manyLinks = Array.from(
      { length: 200 },
      (_, index) =>
        `- Link ${index} ([validated by valid](../../src/valid.ts#L2))`,
    ).join("\n");
    const { handle, comments, readyCalls, readAtHead } = scene({
      changedFiles: ["specs/big/spec.md"],
      files: { ...BRANCH_FILES, "specs/big/spec.md": manyLinks },
    });

    const report = await handle(brief(WRITTEN), tools(SECTIONED));

    expect({
      outcome: report.outcome,
      readyCalls,
      comments,
      readsOfTarget: readAtHead.filter((path) => path === "src/valid.ts")
        .length,
    }).toEqual({
      outcome: "success",
      readyCalls: [42],
      comments: [],
      readsOfTarget: 1,
    });
  });

  it("reads a changed markdown file once when another changed doc links into it", async () => {
    const { handle, comments, readyCalls, readAtHead } = scene({
      changedFiles: ["specs/a/spec.md", "specs/b/spec.md"],
      files: {
        "specs/a/spec.md": [
          "- Live ([see b](../b/spec.md#L1))",
          "- Stale ([past end](../b/spec.md#L9))",
        ].join("\n"),
        "specs/b/spec.md": "live line\n",
      },
    });

    const report = await handle(brief(WRITTEN), tools(SECTIONED));

    expect({
      outcome: report.outcome,
      readyCalls,
      comments,
      readsOfTarget: readAtHead.filter((path) => path === "specs/b/spec.md"),
    }).toEqual({
      outcome: "success",
      readyCalls: [42],
      comments: [
        {
          number: 42,
          body: [
            "**Anchor rot:** these `#Lnn` links in the changed markdown do not land on a live line at the branch head.",
            "",
            "- `specs/a/spec.md` → `../b/spec.md#L9` (specs/b/spec.md): past end of file",
          ].join("\n"),
        },
      ],
      readsOfTarget: ["specs/b/spec.md"],
    });
  });

  it("posts no comment when a link target the tree lists cannot be read", async () => {
    const { handle, comments, readyCalls } = scene({
      changedFiles: ["specs/throttled/spec.md"],
      files: {
        "specs/throttled/spec.md":
          "- Throttled ([validated by t](../../src/throttled.ts#L2))",
      },
      throttled: ["src/throttled.ts"],
    });

    const report = await handle(brief(WRITTEN), tools(SECTIONED));

    expect({
      outcome: report.outcome,
      readyCalls,
      comments,
    }).toEqual({ outcome: "success", readyCalls: [42], comments: [] });
  });

  it("keeps at most 8 file reads in flight when a spec links 50 distinct files", async () => {
    const targets = Array.from(
      { length: 50 },
      (_, index) => `src/f${index}.ts`,
    );
    const spec = targets
      .map(
        (path, index) => `- Link ${index} ([validated by f](../../${path}#L2))`,
      )
      .join("\n");
    const targetFiles = Object.fromEntries(
      targets.map((path) => [path, "// header\nexport const live = 1;\n"]),
    );
    const { handle, readyCalls, readAtHead, peak } = scene({
      changedFiles: ["specs/big/spec.md"],
      files: { "specs/big/spec.md": spec, ...targetFiles },
    });

    const report = await handle(brief(WRITTEN), tools(SECTIONED));

    expect({
      outcome: report.outcome,
      readyCalls,
      allTargetsRead: targets.every((path) => readAtHead.includes(path)),
      atMostEight: peak.value <= 8,
    }).toEqual({
      outcome: "success",
      readyCalls: [42],
      allTargetsRead: true,
      atMostEight: true,
    });
  });

  it("posts no comment and still takes the PR out of draft when no markdown file changed", async () => {
    const { handle, comments, readyCalls, listedPulls, readAtHead } = scene({
      changedFiles: ["src/ignored.ts"],
    });

    const report = await handle(brief(WRITTEN), tools(SECTIONED));

    expect({
      outcome: report.outcome,
      listedPulls,
      readAtHead,
      comments,
      readyCalls,
    }).toEqual({
      outcome: "success",
      listedPulls: [42],
      readAtHead: [],
      comments: [],
      readyCalls: [42],
    });
  });

  it("logs the error and still takes the PR out of draft when the anchor-rot check fails", async () => {
    const logged: string[] = [];

    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });

    const { handle, comments, readyCalls } = scene({
      listFilesError: new Error("GitHub API 503"),
    });

    const report = await handle(brief(WRITTEN), tools(SECTIONED));

    expect({
      outcome: report.outcome,
      readyCalls,
      comments,
      loggedFailure: logged.some((line) => line.includes("GitHub API 503")),
    }).toEqual({
      outcome: "success",
      readyCalls: [42],
      comments: [],
      loggedFailure: true,
    });
  });

  it("reads at the branch when the pull request has no headSha, and reads nothing when it has no ref at all", async () => {
    const atBranch = await runHeadRefScene({ branch: BRANCH });
    const withoutRef = await runHeadRefScene({ branch: "" });

    expect({ atBranch, withoutRef }).toEqual({
      atBranch: {
        outcome: "success",
        readyCalls: [42],
        commentedWithGone: [true],
        reads: [["specs/a.md", BRANCH]],
      },
      withoutRef: {
        outcome: "success",
        readyCalls: [42],
        commentedWithGone: [],
        reads: [],
      },
    });
  });
});

interface SceneOptions {
  changedFiles?: string[];
  listFilesError?: Error;
  files?: Record<string, string>;
  throttled?: string[];
}

function scene({
  changedFiles = [],
  listFilesError,
  files = BRANCH_FILES,
  throttled = [],
}: SceneOptions = {}) {
  const comments: Array<{ number: number; body: string }> = [];
  const readyCalls: number[] = [];
  const listedPulls: number[] = [];
  const readAtHead: string[] = [];
  const peak = { value: 0 };
  let inFlight = 0;
  const pulls = {
    update: () => Promise.resolve(),
    markReady: (number: number) => {
      readyCalls.push(number);

      return Promise.resolve();
    },
    listFiles: (number: number) => {
      listedPulls.push(number);

      return listFilesError
        ? Promise.reject(listFilesError)
        : Promise.resolve(changedFiles);
    },
    get: (number: number): Promise<PullRef | null> =>
      Promise.resolve({
        repo: "re-cinq/app",
        number,
        title: "Draft title",
        branch: BRANCH,
        state: "open",
        labels: [],
        url: PR_URL,
        draft: true,
        headSha: HEAD_SHA,
      }),
    comment: (number: number, body: string) => {
      comments.push({ number, body });

      return Promise.resolve();
    },
  };
  const repo = {
    tree: (ref?: string) =>
      Promise.resolve(
        ref && VALID_REFS.has(ref) ? [...Object.keys(files), ...throttled] : [],
      ),
    read: (path: string, ref?: string) => {
      if (!ref || !VALID_REFS.has(ref)) {
        return Promise.resolve(null);
      }
      readAtHead.push(path);
      inFlight += 1;
      peak.value = Math.max(peak.value, inFlight);

      return new Promise<string | null>((resolve) => {
        setTimeout(() => {
          inFlight -= 1;
          resolve(files[path] ?? null);
        }, 1);
      });
    },
  };
  const deps = {
    pulls: () => Promise.resolve(pulls),
    template: () => Promise.resolve(null),
    repo: () => Promise.resolve(repo),
  };

  return {
    handle: markReadyHandle(deps),
    comments,
    readyCalls,
    listedPulls,
    readAtHead,
    peak,
  };
}

async function runHeadRefScene(pull: { headSha?: string; branch: string }) {
  const reads: Array<[string, string | undefined]> = [];
  const comments: string[] = [];
  const readyCalls: number[] = [];
  const handle = markReadyHandle({
    pulls: () =>
      Promise.resolve({
        update: () => Promise.resolve(),
        markReady: (prNumber: number) => {
          readyCalls.push(prNumber);

          return Promise.resolve();
        },
        listFiles: () => Promise.resolve(["specs/a.md"]),
        get: () => Promise.resolve(pull),
        comment: (_prNumber: number, body: string) => {
          comments.push(body);

          return Promise.resolve();
        },
      }),
    template: () => Promise.resolve(null),
    repo: () =>
      Promise.resolve({
        tree: (ref?: string) => Promise.resolve(ref ? ["specs/a.md"] : []),
        read: (path: string, ref?: string) => {
          reads.push([path, ref]);

          return Promise.resolve(
            path === "specs/a.md" ? "[x](src/gone.ts#L1)" : null,
          );
        },
      }),
  });
  const report = await handle(brief(WRITTEN), tools(SECTIONED));

  return {
    outcome: report.outcome,
    readyCalls,
    commentedWithGone: comments.map((body) => body.includes("src/gone.ts#L1")),
    reads,
  };
}

function tools(prBody: string): Tools {
  return {
    read: () => Promise.resolve(Buffer.from(prBody)),
    produce: () => Promise.resolve(),
    modelCall: () => Promise.resolve(),
    start: () => Promise.reject(new Error("unexpected start")),
    signal: new AbortController().signal,
  };
}

function brief(needs: Record<string, string> = {}): Brief {
  return {
    visitId: "visit-mark-ready",
    ...runCoordinates,
    iteration: 1,
    needs: { pr_url: PR_URL, task_id: "task-1", ...needs },
  };
}

describe("loop-mark-ready anchor-rot check refusals", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does not check the default branch and posts no comment when the pull request lookup answers nothing", async () => {
    silence();
    const { handle, comments, readyCalls, reads } = refusalScene({
      get: () => Promise.resolve(null),
    });

    const report = await handle(brief(WRITTEN), tools(SECTIONED));

    expect({
      outcome: report.outcome,
      readyCalls,
      comments,
      refless: reads.filter((read) => read.ref === undefined),
    }).toEqual({
      outcome: "success",
      readyCalls: [42],
      comments: [],
      refless: [],
    });
  });

  it("does not resolve a link that climbs above the repository root to a root file", async () => {
    const { handle, comments, readyCalls } = refusalScene({
      files: {
        "specs/auth/spec.md":
          "- Climbs out ([escape](../../../../config/valid.yaml#L2))",
        "config/valid.yaml": BRANCH_FILES["config/valid.yaml"],
      },
    });

    const report = await handle(brief(WRITTEN), tools(SECTIONED));

    expect({
      outcome: report.outcome,
      readyCalls,
      commented: comments.map((comment) => comment.number),
      listsEscape: comments.some((comment) =>
        comment.body.includes("../../../../config/valid.yaml#L2"),
      ),
    }).toEqual({
      outcome: "success",
      readyCalls: [42],
      commented: [42],
      listsEscape: true,
    });
  });

  it("logs, posts no comment and still takes the PR out of draft when the pull request lookup fails", async () => {
    const logged = silence();
    const { handle, comments, readyCalls } = refusalScene({
      get: () => Promise.reject(new Error("pulls.get 502")),
    });

    const report = await handle(brief(WRITTEN), tools(SECTIONED));

    expect({
      outcome: report.outcome,
      readyCalls,
      comments,
      loggedFailure: logged.some((line) => line.includes("pulls.get 502")),
    }).toEqual({
      outcome: "success",
      readyCalls: [42],
      comments: [],
      loggedFailure: true,
    });
  });

  it("posts no partial comment when reading a link target fails part-way", async () => {
    const logged = silence();
    const { handle, comments, readyCalls } = refusalScene({
      readError: { path: "src/blanked.ts", error: new Error("read timeout") },
    });

    const report = await handle(brief(WRITTEN), tools(SECTIONED));

    expect({
      outcome: report.outcome,
      readyCalls,
      comments,
      loggedFailure: logged.some((line) => line.includes("read timeout")),
    }).toEqual({
      outcome: "success",
      readyCalls: [42],
      comments: [],
      loggedFailure: true,
    });
  });

  it("still takes the PR out of draft when posting the rot comment fails", async () => {
    const logged = silence();
    const { handle, readyCalls } = refusalScene({
      comment: () => Promise.reject(new Error("comment 403")),
    });

    const report = await handle(brief(WRITTEN), tools(SECTIONED));

    expect({
      outcome: report.outcome,
      readyCalls,
      loggedFailure: logged.some((line) => line.includes("comment 403")),
    }).toEqual({
      outcome: "success",
      readyCalls: [42],
      loggedFailure: true,
    });
  });

  it("logs, posts no comment and still takes the PR out of draft when the tree read fails", async () => {
    const logged = silence();
    const { handle, comments, readyCalls, reads } = refusalScene({
      treeError: new Error("getTree 403"),
    });

    const report = await handle(brief(WRITTEN), tools(SECTIONED));

    expect({
      outcome: report.outcome,
      readyCalls,
      comments,
      reads,
      loggedFailure: logged.some((line) => line.includes("getTree 403")),
    }).toEqual({
      outcome: "success",
      readyCalls: [42],
      comments: [],
      reads: [],
      loggedFailure: true,
    });
  });
});

describe("loop-mark-ready anchor-rot check refusals, review", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // eslint-disable-next-line re-lint/max-comment-lines
  // lore:validates specs/implementation-loop/spec.md#FR14
  it("does not read the default branch and posts no comment when the pull request lookup answers no head ref", async () => {
    silence();
    const { handle, comments, readyCalls, reads } = refusalScene({
      get: (number: number) =>
        Promise.resolve({
          repo: "re-cinq/app",
          number,
          title: "Draft title",
          branch: "",
          state: "open",
          labels: [],
          url: PR_URL,
          draft: true,
        }),
    });

    const report = await handle(brief(WRITTEN), tools(SECTIONED));

    expect({
      outcome: report.outcome,
      readyCalls,
      comments,
      headless: reads.filter((read) => !read.ref),
    }).toEqual({
      outcome: "success",
      readyCalls: [42],
      comments: [],
      headless: [],
    });
  });

  // eslint-disable-next-line re-lint/max-comment-lines
  // lore:validates specs/implementation-loop/spec.md#FR14
  it("logs, posts no comment and still takes the PR out of draft when the changed-files lookup answers something that is not a file list", async () => {
    const logged = silence();
    const { handle, comments, readyCalls, reads } = refusalScene({
      listFiles: () =>
        Promise.resolve({ message: "Not Found" } as unknown as string[]),
    });

    const report = await handle(brief(WRITTEN), tools(SECTIONED));

    expect({
      outcome: report.outcome,
      readyCalls,
      comments,
      reads,
      logged: logged.some((line) => line.includes("anchor-rot check failed")),
    }).toEqual({
      outcome: "success",
      readyCalls: [42],
      comments: [],
      reads: [],
      logged: true,
    });
  });

  // eslint-disable-next-line re-lint/max-comment-lines
  // lore:validates specs/implementation-loop/spec.md#FR14
  it("reads link targets only from the pull request's own repository", async () => {
    const { handle, repoAsked } = refusalScene();

    await handle(brief(WRITTEN), tools(SECTIONED));

    expect(new Set(repoAsked)).toEqual(new Set(["re-cinq/app"]));
  });

  // eslint-disable-next-line re-lint/max-comment-lines
  // lore:validates specs/implementation-loop/spec.md#FR14
  it("logs, posts no comment and still takes the PR out of draft when reading a link target answers something that is not file contents", async () => {
    const logged = silence();
    const { handle, comments, readyCalls } = refusalScene({
      files: {
        ...BRANCH_FILES,
        "src/blanked.ts": { message: "Not Found" } as unknown as string,
      },
    });

    const report = await handle(brief(WRITTEN), tools(SECTIONED));

    expect({
      outcome: report.outcome,
      readyCalls,
      comments,
      logged: logged.some((line) => line.includes("anchor-rot check failed")),
    }).toEqual({
      outcome: "success",
      readyCalls: [42],
      comments: [],
      logged: true,
    });
  });
});

interface RefusalOptions {
  files?: Record<string, string>;
  get?: (number: number) => Promise<PullRef | null>;
  comment?: (number: number, body: string) => Promise<void>;
  readError?: { path: string; error: Error };
  listFiles?: (number: number) => Promise<string[]>;
  treeError?: Error;
}

function refusalScene({
  files = BRANCH_FILES,
  get,
  comment,
  readError,
  listFiles,
  treeError,
}: RefusalOptions = {}) {
  const repoAsked: string[] = [];
  const comments: Array<{ number: number; body: string }> = [];
  const readyCalls: number[] = [];
  const reads: Array<{ path: string; ref?: string }> = [];
  const pulls = {
    update: () => Promise.resolve(),
    markReady: (number: number) => {
      readyCalls.push(number);

      return Promise.resolve();
    },
    listFiles: listFiles ?? (() => Promise.resolve(["specs/auth/spec.md"])),
    get:
      get ??
      ((number: number): Promise<PullRef | null> =>
        Promise.resolve({
          repo: "re-cinq/app",
          number,
          title: "Draft title",
          branch: BRANCH,
          state: "open",
          labels: [],
          url: PR_URL,
          draft: true,
          headSha: HEAD_SHA,
        })),
    comment:
      comment ??
      ((number: number, body: string) => {
        comments.push({ number, body });

        return Promise.resolve();
      }),
  };
  const repo = {
    tree: () =>
      treeError
        ? Promise.reject(treeError)
        : Promise.resolve(Object.keys(files)),
    read: (path: string, ref?: string) => {
      reads.push({ path, ref });

      if (readError && readError.path === path) {
        return Promise.reject(readError.error);
      }

      return Promise.resolve(files[path] ?? null);
    },
  };

  return {
    handle: markReadyHandle({
      pulls: (name: string) => {
        repoAsked.push(name);

        return Promise.resolve(pulls);
      },
      template: () => Promise.resolve(null),
      repo: (name: string) => {
        repoAsked.push(name);

        return Promise.resolve(repo);
      },
    }),
    comments,
    readyCalls,
    reads,
    repoAsked,
  };
}

function silence(): string[] {
  const logged: string[] = [];
  const keep = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  };

  vi.spyOn(console, "warn").mockImplementation(keep);
  vi.spyOn(console, "error").mockImplementation(keep);

  return logged;
}
