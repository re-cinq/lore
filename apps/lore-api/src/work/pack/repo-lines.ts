import type { RepoLinesApi } from "@re-cinq/floor-client";
import type { RepoPackSyncsPort } from "@re-cinq/lore-shared/project/repo-pack-syncs/repo-pack-syncs-port.js";
import type { RunsOf } from "@re-cinq/lore-shared/project/runs/runs.js";
import {
  floorRepoOf,
  personStart,
  scheduleStart,
} from "@re-cinq/lore-shared/floor/floor-items.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { floorIfConfigured } from "@re-cinq/lore-shared/floor/floor-client.js";
import { lineFloorId } from "./repo-line-ids.js";

export interface RepoLineView {
  name: string;
  floor_id: string;
}

/** The floor's versions of lines a repository (`github.com/<owner>/<repo>`) holds of its own; null on an install with no floor, where no repository holds one. */
export type OwnVersionsOf = (
  floorRepo: string,
) => Pick<RepoLinesApi, "get"> | null;

/** The configured floor's versions of lines each repository holds of its own. */
export const floorOwnVersions: OwnVersionsOf = (floorRepo) =>
  floorIfConfigured()?.lines.forRepo(floorRepo) ?? null;

export interface RepoLinesDeps {
  syncs: Pick<RepoPackSyncsPort, "read">;
  runsOf: RunsOf<"start">;
  ownVersions: OwnVersionsOf;
}

/** The listed lines the floor holds as the repository's own version of a line below. */
export async function ownVersionsAmong(
  ownVersions: OwnVersionsOf,
  repo: string,
  listed: readonly string[],
): Promise<string[]> {
  const versions = ownVersions(floorRepoOf(repo));
  const held = await Promise.all(
    listed.map(async (name) => (await versions?.get(name)) ?? null),
  );

  return listed.filter((_, index) => held[index] !== null);
}

/** The lines the repository's last sync listed, which are the lines of its own it has on the floor or keeps there while the floor refuses to archive them; none before its first sync. A line named like a line below is the repository's own version of it and keeps that line's id. */
export async function listRepoLines(
  deps: Pick<RepoLinesDeps, "syncs" | "ownVersions">,
  repo: string,
): Promise<RepoLineView[]> {
  const listed = (await deps.syncs.read(repo))?.lines ?? [];
  const own = await ownVersionsAmong(deps.ownVersions, repo, listed);

  return listed.map((name) => ({
    name,
    floor_id: floorIdAmong(own, repo, name),
  }));
}

/** Starts one of the repository's own lines for that repository, as the person who asked when there is one; returns the run id. The repository's own version of a line below starts under that line's id, and the floor runs the repository's version for it. */
export async function startRepoLine(
  deps: RepoLinesDeps,
  repo: string,
  line: string,
  githubId: number | undefined,
): Promise<string> {
  const listed = (await deps.syncs.read(repo))?.lines ?? [];
  const name = listed.find((each) => namesLine(repo, each, line));

  enforceTrue(name, apiError(404), `${repo} has no line ${line}`);
  const own = await ownVersionsAmong(deps.ownVersions, repo, [name]);
  const runs = await deps.runsOf(repo);
  const started = await runs.start(floorIdAmong(own, repo, name), {
    startItems:
      githubId === undefined ? scheduleStart() : personStart(githubId),
  });

  return started.run.id;
}

/** A line the repository holds its own version of keeps that line's id; any other line of the repository is `<owner>-<repo>-<line>`. */
export function floorIdAmong(
  ownVersions: readonly string[],
  repo: string,
  name: string,
): string {
  return ownVersions.includes(name) ? name : lineFloorId(repo, name);
}

/** A caller names a listed line by its short name or by its floor id. */
function namesLine(repo: string, listed: string, named: string): boolean {
  return [named, lineFloorId(repo, named)].some(
    (id) => id === listed || id === lineFloorId(repo, listed),
  );
}
