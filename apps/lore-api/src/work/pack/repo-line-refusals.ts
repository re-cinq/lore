import {
  pipelineFolderOf,
  type Pipeline,
  type Refusal,
} from "@re-cinq/floor-pipeline";
import type { FolderFile } from "./repo-pack-agents.js";
import { stationsNamedBy, startEventsOf } from "./scoped-pipeline.js";

const ACTS_FLOOR_WIDE =
  "it would act on the whole floor, and no Lore loop, tick or event starts a repository line";

/** A line file named like a line of the layers below is refused: a repository cannot replace a line yet. */
export function sharedNameRefusal(
  file: FolderFile,
  linesBelow: readonly string[],
): Refusal[] {
  const name = pipelineFolderOf(file.path);

  return name !== undefined && linesBelow.includes(name)
    ? [
        {
          path: file.inRepo,
          reason: `${name} is a line of the layers below, and a repository cannot replace this line yet`,
        },
      ]
    : [];
}

/** The new lines the repository may keep and the ones refused: a refused line refuses only itself. `floorStations` is what the floor holds; undefined skips that check, for a reader with no floor in reach. */
export function checkedLines(
  pipelines: Pipeline[],
  floorStations: ReadonlySet<string> | undefined,
) {
  const reasons = pipelines.map((pipeline) =>
    repoLineReason(pipeline, floorStations),
  );

  return {
    accepted: pipelines.filter((_, index) => reasons[index] === undefined),
    refused: pipelines.flatMap((pipeline, index) =>
      refusalOf(pipeline, reasons[index]),
    ),
  };
}

function refusalOf(pipeline: Pipeline, reason: string | undefined): Refusal[] {
  return reason === undefined
    ? []
    : [
        {
          path: `.lore/lines/${pipeline.line?.id}/assembly-line.yaml`,
          reason,
        },
      ];
}

/** Why a line file named like a line of the layers below is refused, or undefined when no line below has its name. */
export function sharedNameReason(
  path: string,
  linesBelow: readonly string[],
): string | undefined {
  const name = pipelineFolderOf(path);

  return name !== undefined && linesBelow.includes(name)
    ? `${name} is a line of the layers below, and a repository cannot replace this line yet`
    : undefined;
}

/** Why a new line of a repository is refused, or undefined. */
function repoLineReason(
  pipeline: Pipeline,
  floorStations: ReadonlySet<string> | undefined,
): string | undefined {
  const reasons = [
    ...floorWideKeys(pipeline).map(
      (key) => `a repository line cannot carry \`${key}\`: ${ACTS_FLOOR_WIDE}`,
    ),
    ...(floorStations === undefined
      ? []
      : undeclaredStations(pipeline, floorStations).map(
          (station) =>
            `the line names the station ${station}, which the file does not declare and the floor does not hold`,
        )),
  ];

  return reasons.length === 0 ? undefined : reasons.join("; ");
}

/** The keys of a repository line file that the floor would act on for every repository. */
function floorWideKeys(pipeline: Pipeline): string[] {
  const { lines, stations, agentDefinitions, schedules } = pipeline.archive;
  const archives = [lines, stations, agentDefinitions, schedules].some(
    (ids) => ids.length > 0,
  );

  return [
    ...(pipeline.schedules.length > 0 ? ["schedules:"] : []),
    ...(archives ? ["archive:"] : []),
    ...(startEventsOf(pipeline).length > 0 ? ["start.on:"] : []),
  ];
}

function undeclaredStations(
  pipeline: Pipeline,
  floorStations: ReadonlySet<string>,
): string[] {
  const declared = new Set(pipeline.stations.map((station) => station.id));

  return [
    ...new Set(
      stationsNamedBy(pipeline).filter(
        (station) => !declared.has(station) && !floorStations.has(station),
      ),
    ),
  ];
}
