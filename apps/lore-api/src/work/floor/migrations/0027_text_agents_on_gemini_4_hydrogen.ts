// The weekly changelog, release notes and daily digest agents ship on gemini-4-hydrogen since 2026-11-25 (they were on gemini-3-flash-preview); a floor that already holds them keeps the old model until this runs.
import { shippedModelsOf } from "../floor-migrations.js";

export const migrate = shippedModelsOf([
  "changelog-intro",
  "release-notes",
  "digest-refine",
]);
