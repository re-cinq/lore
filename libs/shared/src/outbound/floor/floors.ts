import { z } from "zod";
import { enforceTrue } from "../../lib/enforce.js";
import {
  floorClient,
  floorIfConfigured,
  guardedFloorClient,
} from "./floor-client.js";

type FloorClient = ReturnType<typeof floorClient>;

export interface KnownFloor {
  publicUrl: string;
  client: FloorClient;
}

/** The floors Lore knows by public URL: the primary floor at LORE_FLOOR_PUBLIC_URL plus any configured in LORE_FLOORS. */
export function knownFloors(): KnownFloor[] {
  const floors = [...primaryFloor(), ...extraFloors()];
  const urls = floors.map((floor) => floor.publicUrl);

  enforceTrue(
    new Set(urls).size === urls.length,
    Error,
    "Known floors must have distinct publicUrl values",
  );

  return floors;
}

/** The client of the floor at `publicUrl`, or null when Lore knows no such floor. */
export function floorAt(publicUrl: string): FloorClient | null {
  return (
    knownFloors().find((floor) => floor.publicUrl === publicUrl)?.client ?? null
  );
}

function primaryFloor(): KnownFloor[] {
  const publicUrl = process.env.LORE_FLOOR_PUBLIC_URL;

  if (!publicUrl) {
    return [];
  }
  const client = floorIfConfigured();

  return client ? [{ publicUrl, client }] : [];
}

let cachedExtra: { raw: string; floors: KnownFloor[] } | null = null;

function extraFloors(): KnownFloor[] {
  const raw = process.env.LORE_FLOORS;

  if (!raw) {
    return [];
  }

  if (cachedExtra?.raw === raw) {
    return cachedExtra.floors;
  }
  const floors = parseExtraFloors(raw);

  cachedExtra = { raw, floors };

  return floors;
}

const ConfiguredFloorsSchema = z.array(
  z.object({
    publicUrl: z.string().min(1),
    apiUrl: z.string().min(1),
    serviceToken: z.string().min(1),
  }),
);

function parseExtraFloors(raw: string): KnownFloor[] {
  const parsed = ConfiguredFloorsSchema.safeParse(JSON.parse(raw));

  enforceTrue(
    parsed.success,
    Error,
    "LORE_FLOORS must be a JSON array of {publicUrl, apiUrl, serviceToken}",
  );

  return parsed.data.map((entry) => ({
    publicUrl: entry.publicUrl,
    client: guardedFloorClient({
      FLOOR_API_URL: entry.apiUrl,
      FLOOR_SERVICE_TOKEN: entry.serviceToken,
    }),
  }));
}
