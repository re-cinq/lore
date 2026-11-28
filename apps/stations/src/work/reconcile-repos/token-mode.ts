// The token-mode half of a repository's move (specs/machine-callers-own-credentials FR-253, FR-308): on an install whose CI mode is `token`, the repository's LORE_INGEST_TOKEN secret is replaced with the repository's own stored CI token and no identity pull request is opened.

export const INGEST_SECRET = "LORE_INGEST_TOKEN";

export interface TokenMoveDeps {
  tokenMoved: () => Promise<boolean>;
  /** The repository's stored CI token (lore-api's ci-token route). */
  mint: () => Promise<string>;
  writeSecret: (name: string, value: string) => Promise<void>;
  recordMoved: () => Promise<void>;
}

/** Writes the secret once; token_moved is recorded only after the write, so a failed write is asked again on the next run (FR-251) and a moved repository costs one row read (FR-243). Rejects when a step fails. */
export async function moveToken(deps: TokenMoveDeps): Promise<void> {
  if (await deps.tokenMoved()) {
    return;
  }
  await deps.writeSecret(INGEST_SECRET, await deps.mint());
  await deps.recordMoved();
}

export interface SecretDropDeps {
  deleteSecret: (name: string) => Promise<void>;
  recordDeleted: () => Promise<void>;
}

/** FR-486, FR-487: deletes the LORE_INGEST_TOKEN secret the withdrawn shared token left behind. The deletion is recorded only after GitHub confirms it, so a failed one is asked again on the next run. Rejects when a step fails. */
export async function dropSharedSecret(deps: SecretDropDeps): Promise<void> {
  await deps.deleteSecret(INGEST_SECRET);
  await deps.recordDeleted();
}
