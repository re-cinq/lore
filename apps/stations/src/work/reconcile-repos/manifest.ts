import type { SweepStationModule } from "../lib/station.js";

/** The reconciliation job (specs/machine-callers-own-credentials FR-241): every onboarded repository's webhook and CI variable moved, once lore-api's switch allows it. */
export const reconcileReposStation: SweepStationModule = {
  manifest: {
    name: "reconcile-repos",
    description:
      "Move every onboarded repository's webhook secret and CI auth variable through lore-api.",
    triggers: [
      { kind: "event", eventNames: ["cron.reconcile_repos.tick"] },
      { kind: "http" },
    ],
  },
  run: async () => (await import("./run.js")).runReconcileRepos(),
};
