/** `<owner>-<repo>`: the front of every floor id a repository's lines, stations and agents get. Owners and repositories that differ only in where a hyphen sits (a-b/c and a/b-c) still share a scope, which the form `<owner>-<repo>-<line>` cannot tell apart. */
export function repoScopeOf(repo: string): string {
  return repo.split("/").map(segmentOf).join("-");
}

export function lineFloorId(repo: string, line: string): string {
  return `${repoScopeOf(repo)}-${segmentOf(line)}`;
}

/** The floor id of the repository's line a caller names by its short name or by its full floor id, when the repository's last sync lists that line; null otherwise. */
export function ownLineFloorId(
  repo: string,
  listedLines: readonly string[],
  named: string,
): string | null {
  return (
    listedLines
      .map((line) => lineFloorId(repo, line))
      .find(
        (floorId) => floorId === named || floorId === lineFloorId(repo, named),
      ) ?? null
  );
}

/** Whether a floor line id sits in the namespace of one of the given repository scopes (`repoScopeOf`). */
export function inAnyScope(
  floorId: string,
  scopes: readonly string[],
): boolean {
  return scopes.some((scope) => floorId.startsWith(`${scope}-`));
}

export function agentFloorId(repo: string, agent: string): string {
  return `${repoScopeOf(repo)}-${segmentOf(agent)}`;
}

/** A station a line file declares is that line's own: two lines of one repository can each declare `work`. */
export function stationFloorId(
  repo: string,
  line: string,
  station: string,
): string {
  return `${lineFloorId(repo, line)}-${segmentOf(station)}`;
}

/** One id segment as the floor spells ids (`^[a-z0-9][a-z0-9-]*$`): `.` and `_` get a spelling of their own, so acme/my.repo, acme/my_repo and acme/my-repo stay three scopes. */
function segmentOf(name: string): string {
  return name
    .toLowerCase()
    .replaceAll(".", "-d-")
    .replaceAll("_", "-u-")
    .replaceAll(/[^a-z0-9-]/g, "-");
}
