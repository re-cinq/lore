export interface Minted {
  /** True for a token minted at POST /api/tokens (a stored row of kind service): on the station-service routes it reaches onboarded repositories only (ADR-056). */
  minted?: true;
}

/** A person's session and a repository's CI token are stored rows too, and are not minted. */
export function mintedOf(kind: string | undefined): Minted {
  return kind === "service" ? { minted: true } : {};
}
