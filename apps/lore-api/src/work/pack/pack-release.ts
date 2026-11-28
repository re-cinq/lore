// Judges whether a client pack's declared Lore range fits the release this install runs.
import { satisfies, valid, validRange } from "semver";
import { parseDocument } from "yaml";
import { z } from "zod";
import type { PackOverlay } from "./pack-loader.js";

export type PackReleaseCheck =
  | { verdict: "accepted" }
  | { verdict: "refused"; reason: string }
  | { verdict: "unverified"; reason: string };

const packManifestSchema = z.object({ lore: z.string() });

export function packReleaseCheck(
  manifestText: string | undefined,
  running: string | null,
): PackReleaseCheck {
  const declared = declaredRange(manifestText);

  if (declared === undefined) {
    return {
      verdict: "unverified",
      reason: `the pack declares no Lore release (lore-pack.yaml with lore: ">=x.y.z"), so its lines are not checked against ${running ?? "an unknown release"}`,
    };
  }

  return checkAgainstRunning(declared, running);
}

function checkAgainstRunning(
  declared: string,
  running: string | null,
): PackReleaseCheck {
  if (running === null || !valid(running)) {
    return unknownRelease(declared, running);
  }

  if (satisfies(running, declared)) {
    return { verdict: "accepted" };
  }

  return {
    verdict: "refused",
    reason: `the pack is written for Lore ${declared} and this install runs ${running}: upgrade Lore before you pull these lines`,
  };
}

function unknownRelease(
  declared: string,
  running: string | null,
): PackReleaseCheck {
  const why =
    running === null
      ? "this install does not know its release (LORE_RELEASE is unset)"
      : `this install's LORE_RELEASE ${running} is not a release`;

  return {
    verdict: "unverified",
    reason: `the pack is written for Lore ${declared}, but ${why}, so the pack's lines are not checked against it`,
  };
}

function declaredRange(manifestText: string | undefined): string | undefined {
  const doc = parseDocument(manifestText ?? "");
  const manifest = packManifestSchema.safeParse(doc.toJS());

  if (doc.errors.length > 0 || !manifest.success) {
    return undefined;
  }

  return validRange(manifest.data.lore) === null
    ? undefined
    : manifest.data.lore;
}

const LINE_FILE = /^[^/]+\/(assembly-line|pipeline)\.ya?ml$/;

/** The overlay without its lines, each one's file refused with the check's reason, when the check refused; the overlay unchanged otherwise. */
export function withReleaseRefusal(
  overlay: PackOverlay,
  check: PackReleaseCheck,
  files: { path: string }[],
): PackOverlay {
  if (check.verdict !== "refused") {
    return overlay;
  }
  const lineRefusals = files
    .filter((file) => LINE_FILE.test(file.path))
    .map(({ path }) => ({ path, reason: check.reason }));

  return {
    ...overlay,
    pipelines: [],
    lineIds: [],
    counts: { ...overlay.counts, pipelines: 0 },
    refused: [...overlay.refused, ...lineRefusals].sort(byPath),
  };
}

function byPath(left: { path: string }, right: { path: string }): number {
  return left.path.localeCompare(right.path);
}
