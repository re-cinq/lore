import type { SweepStationModule } from "../lib/station.js";

/** The client pack's catch-up (specs/client-packs FR-003): every few minutes lore-api reads the pack repo's head again, and each onboarded repository's own `.lore/` folder, so a push whose webhook was dropped still reaches the install. */
export const packSyncTickStation: SweepStationModule = {
  manifest: {
    name: "pack-sync-tick",
    description:
      "Apply the client's pack repository, and each onboarded repository's `.lore/` folder, again when a head moved without a webhook reaching Lore.",
    triggers: [
      { kind: "event", eventNames: ["cron.pack_sync.tick"] },
      { kind: "http" },
    ],
  },
  run: async () => (await import("./run.js")).runPackSyncTick(),
};
