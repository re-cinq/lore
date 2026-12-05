import { isPackFile } from "./pack-loader.js";
import { isRepoPackFile } from "./repo-pack-loader.js";
import type { PackConfig } from "@re-cinq/lore-shared/pack-config.js";
import type { Refusal } from "@re-cinq/floor-pipeline";

/** What the pack repository answers, whichever git host holds it. */
export interface PackReader {
  headCommit(repo: string, ref: string | undefined): Promise<string>;
  tree(repo: string, commit: string): Promise<string[]>;
  fileText(repo: string, path: string, commit: string): Promise<string>;
}

export interface PackFile {
  path: string;
  text: string;
}

export interface FetchedPack {
  commit: string;
  files: PackFile[];
}

export async function fetchPack(
  reader: PackReader,
  config: PackConfig,
): Promise<FetchedPack> {
  const commit = await reader.headCommit(config.repo, config.ref);
  const paths = await reader.tree(config.repo, commit);
  const files = await Promise.all(
    paths
      .filter((path) => isPackFile(path))
      .map(async (path) => ({
        path,
        text: await reader.fileText(config.repo, path, commit),
      })),
  );

  return { commit, files };
}

export interface FetchedRepoPack extends FetchedPack {
  /** The pack files that could not be read, each with the reason. */
  refused: Refusal[];
}

/** A repository's own pack, to apply: read at the head of its default branch and at no other ref, so a pull request cannot change what reviews or merges it. */
export async function fetchRepoPack(
  reader: PackReader,
  repo: string,
): Promise<FetchedRepoPack> {
  return fetchRepoPackToLint(
    reader,
    repo,
    await reader.headCommit(repo, undefined),
  );
}

/** A repository's pack at any commit, for the linter alone: what it answers is checked and reported, never applied. One file that cannot be read is skipped with its reason; the rest of the folder is returned. */
export async function fetchRepoPackToLint(
  reader: PackReader,
  repo: string,
  commit: string,
): Promise<FetchedRepoPack> {
  const paths = await reader.tree(repo, commit);
  const read = await Promise.all(
    paths
      .filter(isRepoPackFile)
      .map((path) => readOrRefusal(reader.fileText(repo, path, commit), path)),
  );

  return {
    commit,
    files: read.filter((file) => "text" in file),
    refused: read.filter((file) => "reason" in file),
  };
}

function readOrRefusal(
  text: Promise<string>,
  path: string,
): Promise<PackFile | Refusal> {
  return text.then(
    (read) => ({ path, text: read }),
    (error: Error) => ({ path, reason: `could not be read: ${error.message}` }),
  );
}
