export const dynamic = "force-dynamic";
import { InsightsHeading } from "@/components/insights/InsightsHeading";
import { StatTile, StatTiles } from "@/components/insights/StatTile";
import { apiFetch } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

type Scorecard = components["schemas"]["Scorecard"];
type ScorecardTile = Scorecard["tiles"][number];

const TILE_STATUS_TEXT: Record<
  Exclude<ScorecardTile["status"], "live">,
  string
> = {
  not_measured: "not measured",
  not_enough_runs: "not enough runs",
};

export default async function ScorecardPage() {
  const scorecard = await readScorecard();

  return (
    <div>
      <InsightsHeading
        title="Scorecard"
        lede={`Last ${scorecard.window_days} days · repositories you can read`}
      />
      <ScorecardTiles tiles={scorecard.tiles} />
    </div>
  );
}

async function readScorecard(): Promise<Scorecard> {
  const result = await apiFetch<Scorecard>(
    "lore-api",
    "/api/analytics/scorecard",
  );

  return result.status === "ok"
    ? result.data
    : { window_days: 30, tiles: [], items: { total: 0, merged: 0 } };
}

function ScorecardTiles({ tiles }: { tiles: ScorecardTile[] }) {
  if (tiles.length === 0) {
    return null;
  }

  return (
    <StatTiles title="Scorecard metrics">
      {tiles.map((tile) => (
        <StatTile
          key={tile.id}
          label={tile.id}
          value={tileDisplayValue(tile)}
        />
      ))}
    </StatTiles>
  );
}

function tileDisplayValue(tile: ScorecardTile): string {
  if (tile.status !== "live") {
    return TILE_STATUS_TEXT[tile.status];
  }

  return tile.value === null || tile.value === undefined
    ? "not measured"
    : String(tile.value);
}
