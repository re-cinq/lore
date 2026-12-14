// A test file on the switch-over's list for which the ledger holds nothing has no link to write, or is deleted; only the repository says which. A deleted one is taken off the list, as no report writes it again and the switch-over would wait for it for good.

/** The list and the repository, as the check asks them. */
export interface GoneFileDeps {
  /** The listed test files the ledger holds nothing for. */
  bare(): Promise<string[]>;
  /** Every path of the default branch's head. */
  tree(): Promise<string[]>;
  unlist(paths: readonly string[]): Promise<void>;
}

/** The repository is asked only when a listed file is bare. */
export async function forgetGoneFiles(deps: GoneFileDeps): Promise<void> {
  const bare = await deps.bare();

  if (bare.length === 0) {
    return;
  }
  const tree = new Set(await deps.tree());
  const gone = bare.filter((path) => !tree.has(path));

  if (gone.length > 0) {
    await deps.unlist(gone);
  }
}
