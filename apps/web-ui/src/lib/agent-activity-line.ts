import type { AgentUsage, DefinitionActivity } from "@/lib/agents-api";
import { formatCost } from "@/lib/task-presenter";
import { formatTokens } from "@/lib/run-tokens";

/** A definition's last-30-days fact: its station visits, never called runs since one run can visit a station many times; unknown reads as a dash, never as "No visits", and so does a definition no shipped line maps a station to, whose visits the floor's per-station costs cannot be traced to. */
export function activityLine(
  activity: Partial<Record<string, DefinitionActivity>> | null,
  name: string,
  usage: AgentUsage | null,
): string {
  const entry = activity?.[name];

  if (entry !== undefined) {
    return visitsLine(entry);
  }

  return activity !== null && usage?.refs[name] !== undefined
    ? "No visits"
    : "—";
}

/** One definition's visits, cost and tokens, a single visit in the singular. */
function visitsLine(entry: DefinitionActivity): string {
  const visits = entry.visits === 1 ? "1 visit" : `${entry.visits} visits`;
  const tokens = formatTokens(entry.tokens_in + entry.tokens_out);

  return `${visits} · ${formatCost(entry.cost_usd)} · ${tokens} tokens`;
}
