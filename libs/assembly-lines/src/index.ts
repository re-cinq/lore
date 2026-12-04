// @re-cinq/lore-assembly-lines — the floor pipeline files (`src/floor-pipelines/*.yaml`, copied beside dist) and the node types; the parsers Lore's floor stations share live in @re-cinq/lore-sdk/station. The definition loader and the transition replay of the engine Lore ran itself were deleted on 2026-10-02.

export {
  type StageOutcome,
  type NodeResult,
  type NodeLlmUsage,
} from "./node-types.js";
