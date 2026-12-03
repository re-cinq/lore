// What each agent definition did on the floor lately: its stations' visits, cost and tokens, read from the floor's costs grouped by station.
import type { CostsRow } from "@re-cinq/floor-client";

const ACTIVITY_DAYS = 30;

export interface DefinitionActivity {
  name: string;
  visits: number;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
}

/** The floor's per-station costs since a moment: org-wide from the floor client, or one repository's from `project.runs`. */
export type StationCosts = (filter: { since: string }) => Promise<CostsRow[]>;

/** The agent definitions' last 30 days on the floor, over whichever station costs it is handed. */
export class AgentActivity {
  constructor(private readonly stationCosts: StationCosts) {}

  /** The 30 days before `now`, per definition; `definitions` names the definition each agent station runs, and is read beside the costs. */
  async lastDays(
    now: Date,
    definitions:
      Promise<ReadonlyMap<string, string>> | ReadonlyMap<string, string>,
  ) {
    const since = new Date(
      now.getTime() - ACTIVITY_DAYS * 86_400_000,
    ).toISOString();
    const [rows, byStation] = await Promise.all([
      this.stationCosts({ since }),
      definitions,
    ]);

    return { since, activity: activityByDefinition(rows, byStation) };
  }
}

/** The floor's per-station rows summed per agent definition, sorted by name; a station no definition runs is left out. */
export function activityByDefinition(
  rows: CostsRow[],
  definitions: ReadonlyMap<string, string>,
): DefinitionActivity[] {
  const byName = new Map<string, DefinitionActivity>();

  rows.forEach((row) => {
    const name = definitions.get(row.key ?? "");

    if (name !== undefined) {
      byName.set(name, addRow(byName.get(name) ?? emptyActivity(name), row));
    }
  });

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function emptyActivity(name: string): DefinitionActivity {
  return { name, visits: 0, costUsd: 0, tokensIn: 0, tokensOut: 0 };
}

function addRow(sum: DefinitionActivity, row: CostsRow): DefinitionActivity {
  return {
    name: sum.name,
    visits: sum.visits + row.visits,
    costUsd: sum.costUsd + row.costUsd,
    tokensIn: sum.tokensIn + row.tokensIn,
    tokensOut: sum.tokensOut + row.tokensOut,
  };
}
