export interface LeftBehind {
  removed: string[];
  /** Names whose file is refused now: they stay as they were and stay listed. */
  kept: string[];
}

/** What the last sync listed that the folder no longer holds: a name whose file is refused now is kept, the rest is the sync's to remove. */
export function leftBehindOf(
  listed: readonly string[],
  isPresent: (name: string) => boolean,
  refusedNames: ReadonlySet<string>,
): LeftBehind {
  const absent = listed.filter((name) => !isPresent(name));

  return {
    removed: absent.filter((name) => !refusedNames.has(name)),
    kept: absent.filter((name) => refusedNames.has(name)),
  };
}
