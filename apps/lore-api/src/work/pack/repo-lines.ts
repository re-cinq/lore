import type { RepoPackSyncsPort } from "@re-cinq/lore-shared/project/repo-pack-syncs/repo-pack-syncs-port.js";
import type { RunsOf } from "@re-cinq/lore-shared/project/runs/runs.js";
import {
  personStart,
  scheduleStart,
} from "@re-cinq/lore-shared/floor/floor-items.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { lineFloorId, ownLineFloorId } from "./repo-line-ids.js";

export interface RepoLineView {
  name: string;
  floor_id: string;
}

export interface RepoLinesDeps {
  syncs: Pick<RepoPackSyncsPort, "read">;
  runsOf: RunsOf<"start">;
}

/** The lines the repository's last sync listed, which are the lines of its own it has on the floor or keeps there while the floor refuses to archive them; none before its first sync. */
export async function listRepoLines(
  syncs: Pick<RepoPackSyncsPort, "read">,
  repo: string,
): Promise<RepoLineView[]> {
  const sync = await syncs.read(repo);

  return (sync?.lines ?? []).map((name) => ({
    name,
    floor_id: lineFloorId(repo, name),
  }));
}

/** Starts one of the repository's own lines for that repository, as the person who asked when there is one; returns the run id. */
export async function startRepoLine(
  deps: RepoLinesDeps,
  repo: string,
  line: string,
  githubId: number | undefined,
): Promise<string> {
  const listed = (await deps.syncs.read(repo))?.lines ?? [];
  const floorId = ownLineFloorId(repo, listed, line);

  enforceTrue(floorId, apiError(404), `${repo} has no line ${line}`);
  const runs = await deps.runsOf(repo);
  const started = await runs.start(floorId, {
    startItems:
      githubId === undefined ? scheduleStart() : personStart(githubId),
  });

  return started.run.id;
}
