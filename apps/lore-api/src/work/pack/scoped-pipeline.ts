import type { Pipeline } from "@re-cinq/floor-pipeline";
import { z } from "zod";
import { agentFloorId, lineFloorId, stationFloorId } from "./repo-line-ids.js";

const LineShape = z.looseObject({
  nodes: z
    .array(z.looseObject({ id: z.string(), station: z.string().optional() }))
    .default([]),
  start: z.looseObject({ on: z.array(z.string()).default([]) }).optional(),
});

type Line = NonNullable<Pipeline["line"]>;
type Station = Pipeline["stations"][number];

interface Scope {
  repo: string;
  line: string;
  declared: ReadonlySet<string>;
  repoNewAgents: ReadonlySet<string>;
}

/** The stations each node of the line names, a pinned `name@hash` as `name`. */
export function stationsNamedBy(pipeline: Pipeline): string[] {
  return lineShapeOf(pipeline).nodes.flatMap((node) =>
    node.station === undefined ? [] : [stationNameOf(node.station)],
  );
}

/** The ids of the line's nodes. */
export function nodeIdsOf(pipeline: Pipeline): string[] {
  return lineShapeOf(pipeline).nodes.map((node) => node.id);
}

/** The events that start the line by themselves. */
export function startEventsOf(pipeline: Pipeline): string[] {
  return lineShapeOf(pipeline).start?.on ?? [];
}

/** The agents of the repository's own that the stations of the file name. */
export function newAgentsNamedBy(
  pipeline: Pipeline,
  repoNewAgents: ReadonlySet<string>,
): string[] {
  const named = pipeline.stations.flatMap(
    (station) => agentOf(station.body) ?? [],
  );

  return [...new Set(named.filter((agent) => repoNewAgents.has(agent)))];
}

/** The pipeline as the floor holds it for the repository: the line, the stations the file declares and the agents new to the repository under ids that name the repository, so no other repository's line, station or agent meets them. A shared agent or a station the floor already holds stays as written. */
export function scopedPipeline(
  repo: string,
  pipeline: Pipeline,
  repoNewAgents: ReadonlySet<string>,
): Pipeline {
  const line = pipeline.line;

  if (line === undefined) {
    return pipeline;
  }
  const declared = new Set(pipeline.stations.map((station) => station.id));
  const scope: Scope = { repo, line: line.id, declared, repoNewAgents };

  return {
    ...pipeline,
    line: scopedLine(line, scope),
    stations: pipeline.stations.map((station) => scopedStation(station, scope)),
  };
}

function scopedLine(line: Line, scope: Scope): Line {
  const shape = LineShape.parse(line.body);
  const nodes = shape.nodes.map((node) => ({
    ...node,
    ...(node.station !== undefined && {
      station: scopedReference(node.station, scope),
    }),
  }));

  return {
    id: lineFloorId(scope.repo, line.id),
    body: { ...line.body, nodes },
  };
}

/** A station of the file becomes the line's own; a pinned `name@hash` keeps its pin, and a station the file does not declare stays. */
function scopedReference(reference: string, scope: Scope): string {
  const name = stationNameOf(reference);

  return scope.declared.has(name)
    ? stationFloorId(scope.repo, scope.line, name) +
        reference.slice(name.length)
    : reference;
}

function scopedStation(station: Station, scope: Scope): Station {
  const agent = agentOf(station.body);
  const isNew = agent !== undefined && scope.repoNewAgents.has(agent);

  return {
    id: stationFloorId(scope.repo, scope.line, station.id),
    body: isNew
      ? { ...station.body, agentDefinition: agentFloorId(scope.repo, agent) }
      : station.body,
  };
}

function lineShapeOf(pipeline: Pipeline) {
  return LineShape.parse(pipeline.line?.body ?? {});
}

export function stationNameOf(reference: string): string {
  return reference.split("@")[0];
}

function agentOf(body: Record<string, unknown>): string | undefined {
  return typeof body.agentDefinition === "string"
    ? body.agentDefinition
    : undefined;
}
