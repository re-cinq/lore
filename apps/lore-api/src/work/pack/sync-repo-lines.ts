import { isFloorProblem, type FloorClient } from "@re-cinq/floor-client";
import type { Pipeline, Put, Refusal } from "@re-cinq/floor-pipeline";
import type { RepoPackSync } from "@re-cinq/lore-shared/models/repo-pack-sync.js";
import type { PackFile } from "./fetch-pack.js";
import { floorSettingsOf } from "./floor-agent-settings.js";
import { leftBehindOf, type LeftBehind } from "./left-behind.js";
import { agentFloorId, lineFloorId, repoScopeOf } from "./repo-line-ids.js";
import { lineOfRepoFile, type RepoPackOverlay } from "./repo-pack-loader.js";
import {
  newAgentsNamedBy,
  scopedPipeline,
  stationNameOf,
} from "./scoped-pipeline.js";

/** What a repository's lines need of the floor. */
export interface RepoLinesFloor {
  lines: Pick<FloorClient["lines"], "get" | "archive">;
  stations: Pick<FloorClient["stations"], "list" | "get" | "archive">;
  agentDefinitions: Pick<
    FloorClient["agentDefinitions"],
    "get" | "put" | "archive"
  >;
  importPipeline(pipeline: Pipeline): Promise<Put[]>;
}

export type LinesLeftBehind = LeftBehind;

/** Only a line the last sync listed is ours to archive: a line the row never listed was put on the floor by someone else. */
export function linesLeftBehind(
  previous: RepoPackSync | null,
  overlay: RepoPackOverlay,
  refused: Refusal[],
): LinesLeftBehind {
  const refusedNames = new Set(
    refused.flatMap((file) => lineOfRepoFile(file.path) ?? []),
  );

  return leftBehindOf(
    previous?.lines ?? [],
    (name) => overlay.lineIds.includes(name),
    refusedNames,
  );
}

/** The stations the floor holds, asked only when the folder has a line file to check them against; undefined otherwise. */
export async function floorStationIds(
  floor: RepoLinesFloor,
  files: readonly PackFile[],
): Promise<ReadonlySet<string> | undefined> {
  if (!files.some((file) => lineOfRepoFile(file.path) !== undefined)) {
    return undefined;
  }

  return new Set((await floor.stations.list()).map((station) => station.id));
}

/** The agents new to the repository that its lines name go to the floor first, then each line with its stations; the floor answers a version it already holds as unchanged, so only a line that differs is reported. */
export async function writeLines(
  floor: RepoLinesFloor,
  repo: string,
  overlay: RepoPackOverlay,
): Promise<string[]> {
  await putAgents(floor, repo, overlay);
  const puts = await Promise.all(
    overlay.pipelines.map((pipeline) =>
      floor.importPipeline(
        scopedPipeline(repo, pipeline, newAgentsOf(overlay)),
      ),
    ),
  );

  return overlay.pipelines.flatMap((pipeline, index) =>
    puts[index].some((put) => put.changed) ? [`line/${pipeline.line?.id}`] : [],
  );
}

async function putAgents(
  floor: RepoLinesFloor,
  repo: string,
  overlay: RepoPackOverlay,
): Promise<void> {
  const wanted = new Set(wantedAgentNames(overlay));

  await Promise.all(
    [...overlay.agents]
      .filter(([name]) => wanted.has(name))
      .map(([name, agent]) =>
        floor.agentDefinitions.put(agentFloorId(repo, name), {
          settings: floorSettingsOf(agent.settings),
        }),
      ),
  );
}

function newAgentsOf(overlay: RepoPackOverlay): ReadonlySet<string> {
  return new Set(
    [...overlay.agents]
      .filter(([, agent]) => agent.source === "new")
      .map(([name]) => name),
  );
}

function wantedAgentNames(overlay: RepoPackOverlay): string[] {
  const repoNew = newAgentsOf(overlay);

  return [
    ...new Set(
      overlay.pipelines.flatMap((pipeline) =>
        newAgentsNamedBy(pipeline, repoNew),
      ),
    ),
  ];
}

export interface RemovedLines {
  changed: string[];
  /** Lines the floor would not archive for open runs: still ours, still listed, tried again at the next sync. */
  blocked: string[];
}

/** Archives each removed line, then its stations, then the agents of the repository's own that no line left on the floor names. Nothing is deleted: the floor keeps every version of what it archives. */
export async function removeLines(
  floor: RepoLinesFloor,
  repo: string,
  left: LinesLeftBehind,
  overlay: RepoPackOverlay,
): Promise<RemovedLines> {
  const removals = await Promise.all(
    left.removed.map((name) => archiveLine(floor, repo, name)),
  );
  const archived = removals.filter((removal) => removal.archived);
  const blocked = removals.filter((removal) => !removal.archived);
  const staying = [...(await keptParts(floor, repo, left.kept)), ...blocked];

  await archiveParts(floor, repo, { archived, overlay, staying });

  return {
    changed: archived
      .filter((removal) => removal.wasHeld)
      .map((removal) => `removed-line/${removal.name}`),
    blocked: blocked.map((removal) => removal.name),
  };
}

async function archiveParts(
  floor: RepoLinesFloor,
  repo: string,
  lines: {
    archived: LineRemoval[];
    overlay: RepoPackOverlay;
    staying: LineParts[];
  },
): Promise<void> {
  const { archived, overlay, staying } = lines;
  const stations = archived.flatMap((removal) => removal.stations);

  await Promise.all(stations.map((id) => archiveIfHeld(floor.stations, id)));
  await archiveUnusedAgents(floor, {
    candidates: archived.flatMap((removal) => removal.agents),
    retained: retainedAgents(repo, overlay, staying),
  });
}

interface LineParts {
  stations: string[];
  /** The agents of the repository's own that the stations name. */
  agents: string[];
}

interface LineRemoval extends LineParts {
  name: string;
  archived: boolean;
  /** False for a line the floor no longer holds: nothing to archive and nothing to report. */
  wasHeld: boolean;
}

async function archiveLine(
  floor: RepoLinesFloor,
  repo: string,
  name: string,
): Promise<LineRemoval> {
  const id = lineFloorId(repo, name);
  const held = await floor.lines.get(id);
  const parts = await partsOf(floor, repo, id, held);

  return held === null
    ? { ...parts, name, wasHeld: false, archived: true }
    : {
        ...parts,
        name,
        wasHeld: true,
        archived: await archivedUnlessBusy(floor, id),
      };
}

/** False when the floor refuses for the line's open runs. */
async function archivedUnlessBusy(
  floor: RepoLinesFloor,
  id: string,
): Promise<boolean> {
  try {
    await floor.lines.archive(id);

    return true;
  } catch (error) {
    if (isFloorProblem(error) && error.status === 409) {
      return false;
    }
    throw error;
  }
}

function keptParts(
  floor: RepoLinesFloor,
  repo: string,
  names: string[],
): Promise<LineParts[]> {
  return Promise.all(
    names.map(async (name) => {
      const id = lineFloorId(repo, name);

      return partsOf(floor, repo, id, await floor.lines.get(id));
    }),
  );
}

/** The stations a line holds as its own and the repository's agents they name, as the floor holds them: the folder that declared them is gone. */
async function partsOf(
  floor: RepoLinesFloor,
  repo: string,
  lineId: string,
  line: Awaited<ReturnType<RepoLinesFloor["lines"]["get"]>>,
): Promise<LineParts> {
  const nodes = line?.body.nodes ?? [];
  const named = nodes.flatMap((node) =>
    node.station === undefined ? [] : [stationNameOf(node.station)],
  );
  const stations = [...new Set(named)].filter((id) =>
    id.startsWith(`${lineId}-`),
  );

  return { stations, agents: await agentsOfStations(floor, repo, stations) };
}

async function agentsOfStations(
  floor: RepoLinesFloor,
  repo: string,
  stations: string[],
): Promise<string[]> {
  const held = await Promise.all(stations.map((id) => floor.stations.get(id)));
  const agents = held.flatMap((station) => station?.body.agentDefinition ?? []);

  return [...new Set(agents)].filter((id) =>
    id.startsWith(`${repoScopeOf(repo)}-`),
  );
}

function retainedAgents(
  repo: string,
  overlay: RepoPackOverlay,
  staying: LineParts[],
): ReadonlySet<string> {
  return new Set([
    ...wantedAgentNames(overlay).map((name) => agentFloorId(repo, name)),
    ...staying.flatMap((parts) => parts.agents),
  ]);
}

async function archiveUnusedAgents(
  floor: RepoLinesFloor,
  agents: { candidates: string[]; retained: ReadonlySet<string> },
): Promise<void> {
  const unused = agents.candidates.filter((id) => !agents.retained.has(id));

  await Promise.all(
    [...new Set(unused)].map((id) => archiveIfHeld(floor.agentDefinitions, id)),
  );
}

async function archiveIfHeld(
  definitions: {
    get(id: string): Promise<unknown>;
    archive(id: string): Promise<void>;
  },
  id: string,
): Promise<void> {
  if ((await definitions.get(id)) !== null) {
    await definitions.archive(id);
  }
}
