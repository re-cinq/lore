// Many entities' neighbours over one predicate in one direction, read from Utopia in one request per 200 entities instead of each entity's whole detail; an older Utopia has no such route, which one reads instance learns once: for every base from a 405, for the one base asked from a 404, which a base Utopia does not hold answers too.

import {
  parseNeighbourRows,
  type EntityFact,
  type NeighbourRow,
} from "../../domain/utopia/read-shapes.js";
import { UtopiaError, type Requester } from "./utopia-client.js";

/** An entity on the other side of a fact, its name empty when Utopia gives none. */
export interface EntityNeighbour {
  id: string;
  name: string;
}

/** The entities on the other side of each entity's facts with the predicate in the direction given, a row of Utopia's answer each, by the id asked: every asked id is a key, with no neighbours for an entity that has no such fact or that the base does not hold. Null from a Utopia without the route. */
export type NeighboursRead = (
  kbId: string,
  entityIds: readonly string[],
  predicate: string,
  direction: EntityFact["direction"],
) => Promise<Map<string, EntityNeighbour[]> | null>;

/** The most entity ids Utopia takes in one neighbours request. */
export const NEIGHBOUR_IDS = 200;

/** Why a request got no rows: this Utopia has no neighbours route (405), or it refused this base (404: an old router's answer to the path, or a base Utopia does not hold). */
type NoRoute = "no route" | "refused";

type Ask = (entityIds: string[]) => Promise<NeighbourRow[] | NoRoute>;

/** What one reads instance remembers of the refusals of the route: a 405 for every base, a 404 for the base asked. */
interface Refusals {
  all: boolean;
  bases: Set<string>;
}

/** The neighbours read of one reads instance: `POST /kbs/{kb}/entities/neighbours`, asked no more for any base once it answered a 405, and no more for a base it answered a 404 for. */
export function neighboursReader(
  request: Requester,
  token: string,
): NeighboursRead {
  const refusals: Refusals = { all: false, bases: new Set() };

  return async (kbId, entityIds, predicate, direction) => {
    const ask: Ask = (ids) =>
      request<unknown>(`/kbs/${kbId}/entities/neighbours`, {
        token,
        json: { entity_ids: ids, predicate, direction },
      }).then(parseNeighbourRows, withoutRoute);
    const found = refused(refusals, kbId)
      ? "refused"
      : await neighboursOfAll(ask, entityIds);

    return found instanceof Map ? found : remembered(refusals, kbId, found);
  };
}

function refused(refusals: Refusals, kbId: string): boolean {
  return refusals.all || refusals.bases.has(kbId);
}

/** Keeps the refusal, for every base after a 405 and for this base after a 404, and answers the read null. */
function remembered(refusals: Refusals, kbId: string, why: NoRoute): null {
  refusals.all ||= why === "no route";
  refusals.bases.add(kbId);

  return null;
}

/** The ids asked once each, {@link NEIGHBOUR_IDS} a request, one request after the other; why Utopia answered no rows as soon as a request finds no route. */
async function neighboursOfAll(
  ask: Ask,
  entityIds: readonly string[],
): Promise<Map<string, EntityNeighbour[]> | NoRoute> {
  const ids = [...new Set(entityIds)];
  const found = new Map(ids.map((id) => [id, [] as EntityNeighbour[]]));

  for (let at = 0; at < ids.length; at += NEIGHBOUR_IDS) {
    const rows = await ask(ids.slice(at, at + NEIGHBOUR_IDS));

    if (typeof rows === "string") {
      return rows;
    }
    rows.forEach(({ entityId, id, name }) =>
      found.get(entityId)?.push({ id, name }),
    );
  }

  return found;
}

/** An older Utopia matches the path to its entity detail, a GET only, and answers the POST a 405; a 404 is an older router's answer to the path, or a base Utopia does not hold. */
function withoutRoute(failure: unknown): NoRoute {
  if (failure instanceof UtopiaError && failure.status === 405) {
    return "no route";
  }

  if (failure instanceof UtopiaError && failure.status === 404) {
    return "refused";
  }
  throw failure;
}
