import { errorMessage } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { ensureBranch } from "@re-cinq/lore-shared/project/repo/ensure-branch.js";
import type { RepoFiles } from "@re-cinq/lore-shared/project/repo/repo-files.js";
import type { PullRequests } from "@re-cinq/lore-shared/project/pulls/pull-requests.js";
import {
  repoVariantFiles,
  type ExportedFile,
  type FloorAgentRow,
  type RepoVariantFiles,
} from "./export-repo-variants.js";
import type {
  ExportAgentOverridesResult,
  ExportedRepo,
} from "./export-agent-overrides-result.js";

export const EXPORT_BRANCH = "lore/export-agent-overrides";

const TITLE = "Move this repository's agent overrides into .lore/agents/";
const BODY = `Lore now reads this repository's agent overrides from its \`.lore/agents/\` folder, one \`<agent>.md\` file per agent: the settings in the file's header and the prompt below it.

The files in this pull request hold what this repository's overrides hold today, and nothing more: a setting the repository does not override is not in the file, and a prompt that is the same as the organisation's is left out.

Until this is merged, the overrides keep working exactly as they are. After it is merged, change an override by editing its file; Lore applies the folder on every push to the default branch and removes only the overrides its own earlier sync applied.`;

/** The slice of a repository's GitHub the export writes through; a `Project` is one. */
export interface ExportTarget {
  repo: Pick<
    RepoFiles,
    | "defaultBranch"
    | "readStrict"
    | "branchExists"
    | "createBranch"
    | "commitFile"
  >;
  pulls: Pick<PullRequests, "listByHead" | "open">;
}

export interface ExportDeps {
  /** Every agent definition the floor holds, with its variants. */
  agents(): Promise<FloorAgentRow[]>;
  /** The repository's name as Lore stores it, or null when Lore never onboarded it. */
  onboardedName(repo: string): Promise<string | null>;
  targetFor(repo: string): Promise<ExportTarget>;
}

/** Puts the files of one repository where they go, answering the pull request's address, or null when nothing is opened. */
type Finish = (
  target: ExportTarget,
  files: ExportedFile[],
) => Promise<string | null>;

interface ExportMode {
  dryRun: boolean;
  finish: Finish;
}

/** Exports each repository's variants on the floor as one pull request of `.lore/agents/` files; a repository that fails is reported and the others go on (specs/repo-packs FR-RP-32). A dry run does every read and opens nothing. */
export function exportAgentOverrides(
  deps: ExportDeps,
  options: { dryRun: boolean },
): Promise<ExportAgentOverridesResult> {
  return run(deps, {
    dryRun: options.dryRun,
    finish: options.dryRun ? async () => null : openPull,
  });
}

async function run(
  deps: ExportDeps,
  mode: ExportMode,
): Promise<ExportAgentOverridesResult> {
  const entries = repoVariantFiles(await deps.agents());

  return {
    dry_run: mode.dryRun,
    repos: await Promise.all(
      entries.map((entry) => exportRepo(deps, entry, mode.finish)),
    ),
  };
}

async function exportRepo(
  deps: ExportDeps,
  entry: RepoVariantFiles,
  finish: Finish,
): Promise<ExportedRepo> {
  const outcome: ExportedRepo = {
    repo: entry.repo,
    files: entry.files,
    pull_url: null,
    skipped: null,
    error: null,
  };

  try {
    return { ...outcome, ...(await decide(deps, entry, finish)) };
  } catch (error) {
    return { ...outcome, error: errorMessage(error) };
  }
}

type Decision = Partial<Pick<ExportedRepo, "pull_url" | "skipped">>;

async function decide(
  deps: ExportDeps,
  entry: RepoVariantFiles,
  finish: Finish,
): Promise<Decision> {
  if (entry.files.length === 0 && entry.refused.length === 0) {
    return { skipped: "nothing_to_export" };
  }
  const name = await deps.onboardedName(entry.repo);

  return name === null
    ? { skipped: "not_onboarded" }
    : exportOnboarded(deps, { name, entry, finish });
}

async function exportOnboarded(
  deps: ExportDeps,
  repo: { name: string; entry: RepoVariantFiles; finish: Finish },
): Promise<Decision> {
  const { entry } = repo;

  enforceTrue(
    entry.refused.length === 0,
    Error,
    `no file can hold ${entry.refused.join("; ")}`,
  );
  const target = await deps.targetFor(repo.name);

  return (await alreadyExported(target, entry.files))
    ? { skipped: "already_exported" }
    : { pull_url: await repo.finish(target, entry.files) };
}

/** A pull request from the export branch in any state, or the same files on the default branch, means this repository's export is done or answered. */
async function alreadyExported(
  target: ExportTarget,
  files: ExportedFile[],
): Promise<boolean> {
  const [pulls, base] = await Promise.all([
    target.pulls.listByHead(EXPORT_BRANCH),
    target.repo.defaultBranch(),
  ]);

  return pulls.length > 0 || (await holdsAll(target, base, files));
}

async function holdsAll(
  target: ExportTarget,
  ref: string,
  files: ExportedFile[],
): Promise<boolean> {
  const held = await Promise.all(
    files.map((file) => target.repo.readStrict(file.path, ref)),
  );

  return files.every((file, index) => held[index] === file.content);
}

async function openPull(
  target: ExportTarget,
  files: ExportedFile[],
): Promise<string> {
  await ensureBranch(target.repo, EXPORT_BRANCH);

  for (const file of files) {
    await target.repo.commitFile(
      EXPORT_BRANCH,
      file.path,
      file.content,
      `Add ${file.path}`,
    );
  }
  const pull = await target.pulls.open(EXPORT_BRANCH, {
    title: TITLE,
    body: BODY,
    base: await target.repo.defaultBranch(),
  });

  return pull.url;
}
