/** Old paths (/pipeline, /assembly-lines) live on in GitHub Issues/PR bodies posted before the ADR-024/FR6.41 renames. /pipeline points straight at the current path rather than chaining through /assembly-lines. */
const LEGACY_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ["/pipeline", "/assembly-runs"],
  ["/assembly-lines", "/assembly-runs"],
  ["/api/pipeline", "/api/tasks"],
];

/** Where an old route lives now, with whatever follows its prefix kept, or null when the path is not an old route. The prefix matches in any letter case, as the next.config.ts redirects it replaces did. */
export function legacyRoutePath(pathname: string): string | null {
  const lower = pathname.toLowerCase();
  const moved = LEGACY_PREFIXES.find(
    ([from]) => lower === from || lower.startsWith(`${from}/`),
  );

  return moved ? moved[1] + pathname.slice(moved[0].length) : null;
}
