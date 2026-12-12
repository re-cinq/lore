import type { AgentSettings } from "@re-cinq/floor-client";
import { floorPricesOf } from "./floor-agent-settings.js";
import type { RepoAgent } from "./repo-pack-agents.js";

export function variantOf(agent: RepoAgent): Partial<AgentSettings> {
  if (agent.source === "extension") {
    return { prompt: agent.settings.prompt ?? undefined };
  }

  const {
    prices,
    timeout_minutes: timeoutMinutes,
    model_fallback: modelFallback,
    ...same
  } = agent.sets;
  const floorKeys = {
    ...same,
    modelFallback,
    timeoutMinutes,
    prices: prices && floorPricesOf(prices),
  };

  return Object.fromEntries(
    Object.entries(floorKeys).filter(([, value]) => value != null),
  );
}
