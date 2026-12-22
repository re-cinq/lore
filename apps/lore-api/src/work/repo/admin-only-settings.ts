// Which changes to a repository's settings need `admin` rather than `maintain` (ADR-054, "Amendment: a level for maintainers").

import { isDeepStrictEqual } from "node:util";

type Settings = Record<string, unknown>;

/** The settings a maintainer changes. A key that is not here needs an administrator, so a setting added later is closed until somebody lists it. */
const MAINTAINER_SETTINGS = new Set([
  "auto_merge",
  "auto_review",
  "cross_repo",
  "cross_repo_kbs",
  "cross_repo_repos",
  "digest",
  "dispatch_label",
  "implementation_loop",
  "issue_triage",
  "release",
  "slack_channel_id",
  "spec_tickets",
  "spec_upkeep",
  "trust",
]);

/** The settings of a patch that only an administrator may change. A value sent as it is stored changes nothing, so the settings page can send its whole form. */
export function adminOnlyChanges(
  patch: Settings,
  stored: Settings | null,
): string[] {
  return Object.keys(patch).filter(
    (key) =>
      !MAINTAINER_SETTINGS.has(key) &&
      !isDeepStrictEqual(patch[key] ?? null, stored?.[key] ?? null),
  );
}
