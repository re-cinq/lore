import type { Pipeline, Refusal } from "@re-cinq/floor-pipeline";
import { missingAnsweredStations } from "@re-cinq/lore-shared/loops/answered-stations.js";
import {
  nodeIdsOf,
  stationsNamedBy,
  startEventsOf,
} from "./scoped-pipeline.js";

const ACTS_FLOOR_WIDE = "it would act on the whole floor";
const NO_LORE_START =
  ", and no Lore loop, tick or event starts a repository line";

export interface LineChecks {
  /** The stations the floor holds; undefined skips that check, for a reader with no floor in reach. */
  floorStations: ReadonlySet<string> | undefined;
  /** The lines of the layers below, which a line of the same name is the repository's version of. */
  linesBelow: readonly string[];
}

/** The lines the repository may keep and the ones refused: a refused line refuses only itself. */
export function checkedLines(pipelines: Pipeline[], checks: LineChecks) {
  const reasons = pipelines.map((pipeline) => repoLineReason(pipeline, checks));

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

/** Why a line of a repository is refused, or undefined: a line named like a shipped one must also keep every station Lore answers by name for it. */
function repoLineReason(
  pipeline: Pipeline,
  { floorStations, linesBelow }: LineChecks,
): string | undefined {
  const reasons = [
    ...floorWideKeys(pipeline).map(
      linesBelow.includes(lineIdOf(pipeline))
        ? ownVersionKeyReason
        : newLineKeyReason,
    ),
    ...(floorStations === undefined
      ? []
      : undeclaredStations(pipeline, floorStations).map(
          (station) =>
            `the line names the station ${station}, which the file does not declare and the floor does not hold`,
        )),
    ...leftOutStations(pipeline),
  ];

  return reasons.length === 0 ? undefined : reasons.join("; ");
}

/** Why a new line of the repository may not carry a key that acts on the whole floor: nothing of Lore starts it either. */
function newLineKeyReason(key: string): string {
  return `a repository line cannot carry \`${key}\`: ${ACTS_FLOOR_WIDE}${NO_LORE_START}`;
}

/** Why the repository's version of a line below may not carry a key that acts on the whole floor; Lore and its loops do start that line. */
function ownVersionKeyReason(key: string): string {
  return `a repository's version of a line cannot carry \`${key}\`: ${ACTS_FLOOR_WIDE}`;
}

function lineIdOf(pipeline: Pipeline): string {
  return pipeline.line?.id ?? "";
}

/** One clause per station Lore answers by name for a shipped line that the given version of it leaves out. */
export function leftOutStations(pipeline: Pipeline): string[] {
  const line = lineIdOf(pipeline);

  return missingAnsweredStations(line, nodeIdsOf(pipeline)).map(
    (station) =>
      `the line leaves out the station ${station}, which Lore answers by name for ${line}`,
  );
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
