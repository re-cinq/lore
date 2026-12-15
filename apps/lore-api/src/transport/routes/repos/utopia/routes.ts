import type { Pool } from "pg";
import type { ServerRoute } from "@hapi/hapi";
import { utopiaSetupRoute } from "./setup.js";
import { utopiaBackfillRoute } from "./backfill.js";
import { utopiaCoverageBackfillRoute } from "./coverage-backfill.js";
import { utopiaEdgeSwitchRoute } from "./edge-switch.js";
import { utopiaCommitsRoute } from "./commits.js";
import { utopiaTrackerRoute } from "./tracker.js";
import { utopiaReleasesRoute } from "./releases.js";
import { utopiaResetRoute } from "./reset.js";
import { utopiaMemoryRoute, utopiaOrgMemoryRoute } from "./memory.js";
import { utopiaRestrictBasesRoute } from "./bases.js";
import { utopiaLinkableBasesRoute } from "./linkable-bases.js";

/** The repo's Utopia knowledge base: set it up, fill it with what was ingested before the mirror, its source files and tests among it, move its relations between statement items and edges, and walk its commits, issues, pull requests, tags, releases, memories and episodes; restrict every base Lore set up, and list the bases a repo may link for cross-repo context (specs/utopia-graph-mirror). */
export function utopiaRoutes(getPool: () => Pool | null): ServerRoute[] {
  return [
    utopiaSetupRoute(getPool),
    utopiaBackfillRoute(getPool),
    utopiaCoverageBackfillRoute(getPool),
    utopiaEdgeSwitchRoute(getPool),
    utopiaCommitsRoute(getPool),
    utopiaTrackerRoute(getPool),
    utopiaReleasesRoute(getPool),
    utopiaResetRoute(getPool),
    utopiaMemoryRoute(getPool),
    utopiaOrgMemoryRoute(getPool),
    utopiaRestrictBasesRoute(getPool),
    utopiaLinkableBasesRoute(getPool),
  ];
}
