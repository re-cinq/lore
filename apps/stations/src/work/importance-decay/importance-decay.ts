import { errorMessage, scoreImportance } from "@re-cinq/lore-shared";
import {
  StaleTransitionIncomplete,
  type MemoryLifecyclePort,
} from "@re-cinq/lore-shared/project/memory/memory-lifecycle-port.js";

// Importance decay — evicts low-value memories past a per-agent cap, drops old invalidated facts, and ages unretrieved facts to stale. Moved from the Floor (#1350): pure scoring plus database writes, none of the Floor's three exclusive powers (ADR-024); behaviour unchanged from `memory-lifecycle.ts`, just with the port injected instead of a Floor singleton.

export const MAX_MEMORIES_PER_AGENT = 500;
const MAX_FACTS_PER_AGENT = 2000;
const DECAY_MIN_AGE_DAYS = 30;

export async function importanceDecay(
  memory: MemoryLifecyclePort,
): Promise<string> {
  // One clock for the whole batch: read per iteration, two agents scored milliseconds apart could rank the same memory differently in one run.
  const now = Date.now();

  const totalEvicted = await evictExcessMemories(memory, now);
  const factsEvicted = await evictExcessFactsSafely(memory);
  const stale = await transitionStaleFactsSafely(memory);
  const summary = `Evicted ${totalEvicted} memories, ${factsEvicted} old facts, ${stale.transitioned} stale transitions`;

  return stale.failure === undefined
    ? summary
    : `${summary} (incomplete: ${stale.failure})`;
}

async function evictExcessMemories(
  memory: MemoryLifecyclePort,
  now: number,
): Promise<number> {
  const agents = await memory.countMemoriesByAgentOverCap(
    MAX_MEMORIES_PER_AGENT,
  );
  let totalEvicted = 0;

  for (const { agent_id, cnt } of agents) {
    totalEvicted += await evictOverCap(memory, agent_id, cnt, now);
  }

  return totalEvicted;
}

async function evictExcessFactsSafely(
  memory: MemoryLifecyclePort,
): Promise<number> {
  try {
    return await evictExcessFacts(memory);
  } catch (err) {
    console.warn(
      "[importance-decay] invalidated-fact purge failed:",
      errorMessage(err),
    );

    return 0;
  }
}

async function evictExcessFacts(memory: MemoryLifecyclePort): Promise<number> {
  const factAgents = await memory.countInvalidatedFactsByAgentOverCap(
    MAX_FACTS_PER_AGENT,
    DECAY_MIN_AGE_DAYS,
  );
  let factsEvicted = 0;

  for (const { agent_id, cnt } of factAgents) {
    const excess = cnt - MAX_FACTS_PER_AGENT;

    if (excess > 0) {
      factsEvicted += await memory.deleteOldestInvalidatedFacts(
        agent_id,
        excess,
        DECAY_MIN_AGE_DAYS,
      );
    }
  }

  return factsEvicted;
}

// Non-fatal, exactly as on the Floor: ageing facts to `stale` is a nicety, and failing the whole run over it would leave the eviction unreported. Facts aged before the failure are committed, so they still count.
async function transitionStaleFactsSafely(
  memory: MemoryLifecyclePort,
): Promise<{ transitioned: number; failure?: string }> {
  try {
    return { transitioned: await memory.transitionStaleFacts() };
  } catch (err) {
    console.warn(
      "[importance-decay] stale-fact transition failed:",
      errorMessage(err),
    );

    return {
      transitioned:
        err instanceof StaleTransitionIncomplete ? err.transitioned : 0,
      failure: errorMessage(err),
    };
  }
}

// Evicts one agent back down to the cap, or nothing if it is already under. The count comes from a query that selects agents OVER the cap, so a zero here means the agent dropped below it since — worth handling rather than asserting.
async function evictOverCap(
  memory: MemoryLifecyclePort,
  agentId: string,
  count: number,
  now: number,
): Promise<number> {
  const excess = count - MAX_MEMORIES_PER_AGENT;

  return excess > 0
    ? evictExcessMemoriesForAgent(memory, agentId, excess, now)
    : 0;
}

async function evictExcessMemoriesForAgent(
  memory: MemoryLifecyclePort,
  agentId: string,
  excess: number,
  now: number,
): Promise<number> {
  const toEvict = await lowestScoring(memory, agentId, excess, now);

  if (toEvict.length === 0) {
    return 0;
  }
  const ids = toEvict.map((m) => m.id);

  await memory.softDeleteMemories(ids);
  await memory.writeAuditLog({
    agentId,
    operation: "importance-decay",
    metadata: { evicted: ids.length, lowest_score: toEvict[0]?.importance },
  });

  return toEvict.length;
}

// The `excess` least important memories. TWICE the excess is fetched so scoring has room to choose rather than just taking the oldest — the point of the score is that age alone is a poor proxy for what an agent still needs.
async function lowestScoring(
  memory: MemoryLifecyclePort,
  agentId: string,
  excess: number,
  now: number,
) {
  const candidates = await memory.findDecayCandidates(
    agentId,
    excess * 2,
    DECAY_MIN_AGE_DAYS,
  );

  return candidates
    .map((m) => ({ ...m, importance: scoreImportance(m, now) }))
    .sort((a, b) => a.importance - b.importance)
    .slice(0, excess);
}
