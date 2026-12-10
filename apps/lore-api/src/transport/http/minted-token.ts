export interface Minted {
  /** True for a token minted at POST /api/tokens (a stored row of kind service): on the station-service routes it reaches onboarded repositories only (ADR-056). */
  minted?: true;
  /** The name a minted token was given, which the audit of its GitHub writes names it by. */
  tokenName?: string;
}

/** The name column of a token row. */
export interface TokenNameRow {
  name?: string | null;
}

/** A person's session and a repository's CI token are stored rows too, and are not minted. */
export function mintedOf(row: TokenNameRow & { kind?: string }): Minted {
  return row.kind === "service"
    ? { minted: true, ...(row.name && { tokenName: row.name }) }
    : {};
}
