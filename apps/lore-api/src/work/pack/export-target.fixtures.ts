import { InMemoryPulls } from "@re-cinq/lore-shared/project/pulls/pull-requests-memory.js";
import type { PullDraft } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import type { ExportTarget } from "./export-agent-overrides.js";

const EARLIER: PullDraft = { title: "earlier", body: "", base: "main" };

interface Branches {
  defaultFiles: Map<string, string>;
  branches: Map<string, Map<string, string>>;
  down: { error: Error | null };
}

/** One repository on GitHub, held in memory: its default branch's files, the branches cut from it and the pull requests opened from them. */
export function inMemoryExportRepository(name: string) {
  const held: Branches = {
    defaultFiles: new Map(),
    branches: new Map(),
    down: { error: null },
  };
  const pulls = new InMemoryPulls();

  return {
    defaultFiles: held.defaultFiles,
    branches: held.branches,
    target: () => targetOf(held, pulls, name),
    failWith: (error: Error) => {
      held.down.error = error;
    },
    ...pullSeedsOf(pulls, name),
    opened: (branch: string) => pulls.listByHead(name, branch),
  };
}

function targetOf(
  held: Branches,
  pulls: InMemoryPulls,
  name: string,
): ExportTarget {
  return {
    repo: repoOf(held),
    pulls: {
      listByHead: (branch) => pulls.listByHead(name, branch),
      open: (branch, draft) => pulls.open(name, branch, draft),
    },
  };
}

function repoOf(held: Branches): ExportTarget["repo"] {
  return {
    defaultBranch: async () => {
      if (held.down.error) {
        throw held.down.error;
      }

      return "main";
    },
    readStrict: async (path) => held.defaultFiles.get(path) ?? null,
    branchExists: async (branch) => held.branches.has(branch),
    createBranch: async (branch) => {
      held.branches.set(branch, new Map(held.defaultFiles));
    },
    commitFile: (branch, path, content) =>
      commitTo(held.branches, { branch, path, content }),
  };
}

async function commitTo(
  branches: Map<string, Map<string, string>>,
  file: { branch: string; path: string; content: string },
): Promise<void> {
  const files = branches.get(file.branch);

  files?.set(file.path, file.content);
}

/** Pull requests someone else opened from a branch, and merged or not. */
function pullSeedsOf(pulls: InMemoryPulls, name: string) {
  return {
    seedOpenPull: async (branch: string) => {
      await pulls.open(name, branch, EARLIER);
    },
    seedMergedPull: async (branch: string) => {
      const pull = await pulls.open(name, branch, EARLIER);

      pulls.seedMerged(name, pull.number, "abc123");
    },
  };
}
