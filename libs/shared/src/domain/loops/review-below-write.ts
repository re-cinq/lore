import { parsedSettings } from "./raw-settings.js";

/** The per-repo `review_below_write` setting (specs/machine-callers-own-credentials FR-090), read off the repository's settings however they were stored; off by omission, on only for the literal `true`. */
export function reviewBelowWriteOn(rawSettings: unknown): boolean {
  return (
    (parsedSettings(rawSettings) as { review_below_write?: unknown } | null)
      ?.review_below_write === true
  );
}
