import { type SweepStationModule } from "../lib/station.js";

/** Weekly sweep: merged fixes that reworked files of a change merged within 14 days feed `lore_rework_after_merge_total`. */
export const reworkAfterMergeTickStation: SweepStationModule = {
  manifest: {
    name: "rework-after-merge-tick",
    description:
      "Count merged fix pull requests that touch files of a change merged within the 14 days before, per repository.",
    triggers: [
      { kind: "event", eventNames: ["cron.rework_after_merge.tick"] },
      { kind: "http" },
    ],
  },
  run: async () => (await import("./run.js")).runReworkAfterMergeTick(),
};
