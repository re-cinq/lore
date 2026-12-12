import { isDeepStrictEqual } from "node:util";
import type { Variant } from "@re-cinq/lore-shared/project/agents/agent-defs-floor.js";

export type ValueLayer =
  "lore" | "organisation-pack" | "organisation" | "repository";

export interface SourceFile {
  repo: string;
  path: string;
  commit: string;
}

export interface ValueSource {
  layer: ValueLayer;
  file: SourceFile | null;
}

export interface ValueSourcesInput {
  settings: Variant;
  variant: Variant | null;
  shipped: Variant | undefined;
  repositoryFile: SourceFile | null;
  packFile: SourceFile | null;
  baseImage: string | null;
}

const TOP_LEVEL_FIELDS = [
  ["model", "model"],
  ["model_fallback", "modelFallback"],
  ["timeout_minutes", "timeoutMinutes"],
  ["prompt", "prompt"],
  ["image", "image"],
] as const;

type FloorKey = (typeof TOP_LEVEL_FIELDS)[number][1];

interface HeldValues {
  own: unknown;
  organisation: unknown;
  shipped: unknown;
  isBaseImage: boolean;
}

/** Names the layer, and the file where one holds it, each agent value comes from. */
export function agentValueSources(
  input: ValueSourcesInput,
): Record<string, ValueSource> {
  const topLevel = TOP_LEVEL_FIELDS.flatMap(([wireName, floorKey]) =>
    topLevelEntry(input, wireName, floorKey),
  );

  return Object.fromEntries([...topLevel, ...configEntries(input)]);
}

function topLevelEntry(
  input: ValueSourcesInput,
  wireName: string,
  floorKey: FloorKey,
): [string, ValueSource][] {
  const held = topLevelHeld(input, floorKey);
  const isHeld = held.own !== undefined || held.organisation !== undefined;

  return isHeld || held.isBaseImage ? [[wireName, sourceOf(input, held)]] : [];
}

function topLevelHeld(
  input: ValueSourcesInput,
  floorKey: FloorKey,
): HeldValues {
  const own = input.variant?.[floorKey];

  return {
    own,
    organisation: input.settings[floorKey],
    shipped: input.shipped?.[floorKey],
    isBaseImage:
      floorKey === "image" && own === undefined && input.baseImage !== null,
  };
}

function configEntries(input: ValueSourcesInput): [string, ValueSource][] {
  const own = configOf(input.variant);
  const organisation = configOf(input.settings);
  const shipped = configOf(input.shipped);
  const keys = new Set([...Object.keys(organisation), ...Object.keys(own)]);

  return [...keys].map((key) => [
    `config.${key}`,
    sourceOf(input, {
      own: own[key],
      organisation: organisation[key],
      shipped: shipped[key],
      isBaseImage: false,
    }),
  ]);
}

function sourceOf(input: ValueSourcesInput, held: HeldValues): ValueSource {
  if (held.own !== undefined) {
    return { layer: "repository", file: input.repositoryFile };
  }

  if (held.isBaseImage) {
    return { layer: "repository", file: null };
  }

  return layerBelowRepository(input, held);
}

function layerBelowRepository(
  input: ValueSourcesInput,
  held: HeldValues,
): ValueSource {
  if (input.shipped && isDeepStrictEqual(held.organisation, held.shipped)) {
    return { layer: "lore", file: null };
  }

  if (input.packFile !== null) {
    return { layer: "organisation-pack", file: input.packFile };
  }

  return { layer: "organisation", file: null };
}

function configOf(layer: Variant | null | undefined): Record<string, unknown> {
  return layer?.config ?? {};
}
