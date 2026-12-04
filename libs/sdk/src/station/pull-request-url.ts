// A pull request's address read back into its repository and number, for a station handed it as a need (specs/lore-sdk FR-020).

import { enforceTrue } from "../lore-error.js";

export interface PullRequestLocation {
  repo: string;
  prNumber: number;
}

/** `https://<host>/owner/name/pull/<n>`, with or without a trailing slash; anything else throws. `host` is the GitHub the install talks to, `github.com` unless named. */
export function parsePullRequestUrl(
  url: string,
  host = "github.com",
): PullRequestLocation {
  const trimmed = url.trim();
  const origin = `https://${host}/`;
  const match = trimmed.startsWith(origin)
    ? /^([^/\s]+\/[^/\s]+)\/pull\/(\d+)\/?$/.exec(trimmed.slice(origin.length))
    : null;

  enforceTrue(
    match,
    (message) => new Error(message),
    `not a GitHub pull request url: ${url}`,
  );

  return { repo: match[1], prNumber: Number(match[2]) };
}
