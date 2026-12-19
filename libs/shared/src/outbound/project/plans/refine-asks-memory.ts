// The pending Refine in memory: the behaviour `RefineAsks` promises, for tests that need the ask to outlive the call that wrote it.

import type { RefineAsk, RefineAsks } from "./refine-asks.js";

export function memoryRefineAsks(): RefineAsks {
  const asks = new Map<string, RefineAsk>();

  return {
    record: async (ask) => {
      asks.set(ask.planId, ask);
    },
    pending: async (planId) => asks.get(planId) ?? null,
    clear: async (planId) => {
      asks.delete(planId);
    },
  };
}
