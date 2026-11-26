// Whether the visit a gateway token names is still open, asked of the floor. Only an "open" answer is kept, and for less than 30 seconds, so a finished visit stops being accepted within that window; any failure to ask refuses (fail-closed).
import type { FloorClient, VisitView } from "@re-cinq/floor-client";
import { floorClient } from "@re-cinq/lore-shared/floor/floor-client.js";

export type GatewayVisitStateResult =
  { ok: true } | { ok: false; reason: "visit_ended" };

export const OPEN_VISIT_TTL_MS = 30_000;

const ENDED: GatewayVisitStateResult = { ok: false, reason: "visit_ended" };
const OPEN: GatewayVisitStateResult = { ok: true };

type VisitFloor = Pick<FloorClient, "stationRuns">;

const openSince = new WeakMap<VisitFloor, Map<string, number>>();

/** Asks the floor for the visit named in `sub`; open is cached under 30 seconds, done, cancelled, unknown or unreachable is refused with `visit_ended`. */
export async function checkGatewayVisitState(
  visitId: unknown,
  floor?: VisitFloor,
): Promise<GatewayVisitStateResult> {
  if (!isVisitId(visitId)) {
    return ENDED;
  }

  try {
    const source: VisitFloor = floor ?? floorClient();

    return await readVisitState(source, visitId);
  } catch {
    return ENDED;
  }
}

/** A decoded `sub` claim can be anything: only a string that is not blank names a visit. */
function isVisitId(sub: unknown): sub is string {
  return typeof sub === "string" && sub.trim() !== "";
}

async function readVisitState(
  floor: VisitFloor,
  visitId: string,
): Promise<GatewayVisitStateResult> {
  const seen = openSeenBy(floor);

  if (hasFreshOpen(seen, visitId)) {
    return OPEN;
  }
  seen.delete(visitId);
  const visit = await floor.stationRuns.get(visitId);

  if (!isOpenVisit(visit, visitId)) {
    return ENDED;
  }
  seen.set(visitId, Date.now());

  return OPEN;
}

function openSeenBy(floor: VisitFloor): Map<string, number> {
  const kept = openSince.get(floor);

  if (kept) {
    return kept;
  }
  const fresh = new Map<string, number>();

  openSince.set(floor, fresh);

  return fresh;
}

function hasFreshOpen(seen: Map<string, number>, visitId: string): boolean {
  const kept = seen.get(visitId);

  return kept !== undefined && Date.now() - kept < OPEN_VISIT_TTL_MS;
}

function isOpenVisit(visit: VisitView | null, visitId: string): boolean {
  if (!visit || visit.id !== visitId) {
    return false;
  }

  return visit.finishedAt === null && visit.report === null;
}
