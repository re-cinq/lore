// Reading a repository's knowledge base as a graph: its ontology, entities by name, one entity's facts, many entities' neighbours over one predicate, the instances of a type with or without a relation, and an entity's neighbourhood, as the Lore person (`UTOPIA_TOKEN`), with the retry and timeout every Utopia call has.

import {
  parseEntityDetail,
  parseEntityMatches,
  parseInstancePage,
  parseNeighbourhood,
  parseOntology,
  type EntityDetail,
  type EntityInstance,
  type EntityNode,
  type InstancePage,
  type Neighbourhood,
  type Ontology,
} from "../../domain/utopia/read-shapes.js";
import { nullWhenNotFound } from "./utopia-reads.js";
import { neighboursReader, type NeighboursRead } from "./utopia-neighbours.js";
import {
  codeReadsFromEdges,
  parseEdgePhases,
} from "../../domain/utopia/edges/edge-phases.js";
import { edgesReader, type EdgesRead } from "./utopia-edge-reads.js";
import {
  utopiaRequester,
  type Requester,
  type UtopiaClientOptions,
  type UtopiaEnv,
} from "./utopia-client.js";

/** The relation an instance must lack: `out` when the instance is its subject (the default), `in` when its object, `either` for both. */
export interface MissingRelation {
  predicate: string;
  direction?: "out" | "in" | "either";
}

export interface InstanceList {
  entities: EntityInstance[];
  total: number;
  /** The relation type and the phrases Utopia counted as the missing relation; null when none was asked. */
  missing: InstancePage["missing"];
}

export interface UtopiaGraphReads {
  /** Read once per base for the life of these reads; a failed read is not kept. */
  ontology(kbId: string): Promise<Ontology>;
  /** Every entity whose canonical name or current alias is exactly `name`, paged to the end. */
  entitiesByName(kbId: string, name: string): Promise<EntityNode[]>;
  /** Every entity whose canonical name or current alias contains `text`, ignoring case, paged to the end: found by the canonical name even before Utopia binds the `known_as` names Lore pushed. */
  entitiesContaining(kbId: string, text: string): Promise<EntityNode[]>;
  /** Null when the base holds no such entity. */
  entityDetail(kbId: string, entityId: string): Promise<EntityDetail | null>;
  /** Many entities' neighbours over one predicate; the ids go out 200 a request, one request after the other. Null from a Utopia without the route: after a 405 these reads ask it for no base, after a 404 no more for that base. */
  neighbours: NeighboursRead;
  /** Every instance of the type, by name, paged to the end. */
  instancesOf(
    kbId: string,
    typeId: string,
    missing?: MissingRelation,
  ): Promise<InstanceList>;
  /** Every live edge of the source touching the named entity at either end (RC-055); present only once the code reads are answered from edges. */
  edgesOf?: EdgesRead;
  /** Utopia stops at 2 hops and 300 nodes; an unknown entity has no nodes. */
  neighbourhood(
    kbId: string,
    entityId: string,
    hops?: 1 | 2,
  ): Promise<Neighbourhood>;
}

/** Utopia's largest page for the entity search and the instance list. */
export const GRAPH_PAGE_SIZE = 100;

/** Null on a deployment that was given no Utopia URL or no token to read it with. */
export function utopiaGraphReadsFrom(
  env: UtopiaEnv & { LORE_UTOPIA_EDGE_RELATIONS?: string },
  options: UtopiaClientOptions = {},
): UtopiaGraphReads | null {
  if (!env.UTOPIA_API_URL || !env.UTOPIA_TOKEN) {
    return null;
  }
  const request = utopiaRequester(env.UTOPIA_API_URL, options);

  return {
    ...graphReadsOver(request, env.UTOPIA_TOKEN),
    ...edgeReadOf(env.LORE_UTOPIA_EDGE_RELATIONS, request, env.UTOPIA_TOKEN),
  };
}

/** The edge read, only once every link the code reads follow is an edge: until then they read the statement items' graph. */
function edgeReadOf(
  setting: string | undefined,
  request: Requester,
  token: string,
): Pick<UtopiaGraphReads, "edgesOf"> {
  return codeReadsFromEdges(parseEdgePhases(setting))
    ? { edgesOf: edgesReader(request, token) }
    : {};
}

type Get = (path: string) => Promise<unknown>;

function graphReadsOver(request: Requester, token: string): UtopiaGraphReads {
  const get: Get = (path) => request<unknown>(path, { token, method: "GET" });

  return {
    ontology: cachedPerBase((kbId) =>
      get(`/kbs/${kbId}/ontology`).then(parseOntology),
    ),
    ...entitySearches(get),
    entityDetail: (kbId, entityId) => entityDetail(get, kbId, entityId),
    neighbours: neighboursReader(request, token),
    instancesOf: (kbId, typeId, missing) =>
      instancesOf(get, `/kbs/${kbId}/ontology/entity-types/${typeId}`, missing),
    neighbourhood: (kbId, entityId, hops = 2) =>
      get(
        `/kbs/${kbId}/graph/neighborhood?entity=${entityId}&hops=${hops}`,
      ).then(parseNeighbourhood),
  };
}

function entityDetail(
  get: Get,
  kbId: string,
  entityId: string,
): Promise<EntityDetail | null> {
  return get(`/kbs/${kbId}/entities/${entityId}`).then(
    parseEntityDetail,
    nullWhenNotFound,
  );
}

function cachedPerBase(
  read: (kbId: string) => Promise<Ontology>,
): (kbId: string) => Promise<Ontology> {
  const byBase = new Map<string, Promise<Ontology>>();

  return (kbId) => {
    const known = byBase.get(kbId);

    if (known) {
      return known;
    }
    const fresh = read(kbId).catch((failure: unknown) => {
      byBase.delete(kbId);
      throw failure;
    });

    byBase.set(kbId, fresh);

    return fresh;
  };
}

/** The exact-name search and the substring search over the same entity listing. */
function entitySearches(
  get: Get,
): Pick<UtopiaGraphReads, "entitiesByName" | "entitiesContaining"> {
  return {
    entitiesByName: (kbId, name) =>
      entitiesAsked(get, kbId, `q=${encodeURIComponent(name)}&exact=true`),
    entitiesContaining: (kbId, text) =>
      entitiesAsked(get, kbId, `q=${encodeURIComponent(text)}`),
  };
}

async function entitiesAsked(
  get: Get,
  kbId: string,
  search: string,
): Promise<EntityNode[]> {
  const query = `${search}&limit=${GRAPH_PAGE_SIZE}`;
  const found = await allPages(async (index) => {
    const matches = parseEntityMatches(
      await get(
        `/kbs/${kbId}/entities?${query}&offset=${index * GRAPH_PAGE_SIZE}`,
      ),
    );

    return { entries: matches.entities, total: matches.total };
  });

  return found.entries;
}

async function instancesOf(
  get: Get,
  typePath: string,
  missing: MissingRelation | undefined,
): Promise<InstanceList> {
  let echo: InstancePage["missing"] = null;
  const found = await allPages(async (index) => {
    const page = parseInstancePage(
      await get(`${typePath}/entities?${instanceQuery(index, missing)}`),
    );

    echo = page.missing;

    return { entries: page.entities, total: page.total };
  });

  return { entities: found.entries, total: found.total, missing: echo };
}

function instanceQuery(
  index: number,
  missing: MissingRelation | undefined,
): string {
  const query = new URLSearchParams({
    page: String(index),
    per: String(GRAPH_PAGE_SIZE),
  });

  if (missing) {
    query.set("missing_predicate", missing.predicate);
    query.set("missing_direction", missing.direction ?? "out");
  }

  return query.toString();
}

interface Page<T> {
  entries: T[];
  total: number;
}

/** Reads page after page until the total is reached or a page comes back short. */
async function allPages<T>(
  pageAt: (index: number) => Promise<Page<T>>,
): Promise<Page<T>> {
  const entries: T[] = [];

  for (let index = 0; ; index++) {
    const page = await pageAt(index);

    entries.push(...page.entries);

    if (page.entries.length < GRAPH_PAGE_SIZE || entries.length >= page.total) {
      return { entries, total: page.total };
    }
  }
}
