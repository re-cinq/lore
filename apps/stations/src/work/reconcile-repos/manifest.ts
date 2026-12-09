import type { SweepStationModule } from "../lib/station.js";

/** A pass reads every onboarded repository's workflows from GitHub, uncapped, and writes a branch, commits and a pull request for at most `WRITES_PER_PASS` of them (#4340): far more than the bus's 600 seconds on a large install. A pass that outlives this is handed out again, and the per-repository lock keeps the two from working on one repository. */
const PASS_SECONDS = 2 * 60 * 60;

/** The reconciliation job (specs/machine-callers-own-credentials FR-241): every onboarded repository's webhook and CI variable moved, once lore-api's switch allows it, and its Lore workflows brought up to date whatever the switch says (#4340). */
export const reconcileReposStation: SweepStationModule = {
  manifest: {
    name: "reconcile-repos",
    description:
      "Move every onboarded repository's webhook secret and CI auth variable through lore-api, and open the pull request that updates its Lore workflows.",
    triggers: [
      {
        kind: "event",
        eventNames: ["cron.reconcile_repos.tick"],
        visibilityTimeoutSeconds: PASS_SECONDS,
      },
      { kind: "http" },
    ],
  },
  run: async (ctx) => (await import("./run.js")).runReconcileRepos(ctx),
};
