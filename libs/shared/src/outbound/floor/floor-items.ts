// How Lore's names are spelled on the floor: a repository as `<github host>/owner/name`, lowered as the floor keeps it, and a run's start items by kind.
import type { Item } from "@re-cinq/floor-client";
import { enforceTrue } from "../../lib/enforce.js";
import { githubHost, githubHostPattern } from "../../domain/github-host.js";

const STARTED_BY = "lore";

export function floorRepoOf(repo: string, host: string = githubHost()): string {
  return `${host}/${repo.toLowerCase()}`;
}

export function loreRepoOf(
  floorRepo: string | null,
  host: string = githubHost(),
): string {
  enforceTrue(
    floorRepo,
    Error,
    "a floor run with no repository has no Lore repository",
  );

  return floorRepo.replace(/^https:\/\//, "").replace(`${host}/`, "");
}

export function pullRequestUrl(
  repo: string,
  prNumber: number,
  host: string = githubHost(),
): string {
  return `https://${host}/${repo}/pull/${prNumber}`;
}

/** The `auto-merge` line's subject argument: one that no other line shares, since the floor holds one open run per repository and subject whichever line it is on. */
export const AUTO_MERGE_SUBJECT = "merge_pr_url";

/** What an `auto-merge` run starts with: the branch, the pull request, its subject, and the head it was started on. */
export function autoMergeStartItems(
  repo: string,
  pull: { branch: string; url: string; headSha?: string },
): Record<string, Item> {
  return {
    repo: gitItem(repo, pull.branch),
    pr_url: valueItem(pull.url),
    [AUTO_MERGE_SUBJECT]: valueItem(pull.url),
    head_sha: valueItem(pull.headSha ?? ""),
    ...scheduleStart(),
  };
}

export interface PullRequestLocation {
  repo: string;
  prNumber: number;
}

/** The inverse of `pullRequestUrl`, for a station handed the address as a need. */
export function parsePullRequestUrl(
  url: string,
  host: string = githubHost(),
): PullRequestLocation {
  const match = new RegExp(
    `^https://${githubHostPattern(host)}/([^/\\s]+/[^/\\s]+)/pull/(\\d+)/?$`,
  ).exec(url.trim());

  enforceTrue(match, Error, `not a GitHub pull request url: ${url}`);

  return { repo: match[1], prNumber: Number(match[2]) };
}

/** The repository and number of an issue or pull request address on `host`, or null for anything else. The scheme and host are read in any letter case, as a URL's are; the path is read as written, and no user, port, query or fragment is taken. Never throws. */
export function parseIssueUrl(
  url: string,
  host: string = githubHost(),
): { repo: string; number: number } | null {
  const trimmed = url.trim();
  const origin = `https://${host}`;
  const path = trimmed.slice(origin.length);
  const match = /^\/([^/\s]+\/[^/\s]+)\/(?:issues|pull)\/(\d+)\/?$/.exec(path);
  const onHost =
    trimmed.slice(0, origin.length).toLowerCase() === origin.toLowerCase();

  return onHost && match ? { repo: match[1], number: Number(match[2]) } : null;
}

/** The branch is kept as written: git reads its case. */
export function gitItem(repo: string, branch: string): Item {
  return { kind: "git", ref: `${floorRepoOf(repo)}@${branch}`, by: STARTED_BY };
}

export interface GitRef {
  repo: string;
  branch: string;
}

/** The inverse of `gitItem`, for a service station handed a git need's ref as `host/owner/name@branch`, or as the floor's clone url `https://host/owner/name@branch` the station SDK builds from a dispatched brief. Splits on the FIRST `@`: a host, owner or repository name can never hold one, while git lets a branch (`feature@v2`), so everything after the first is the branch. */
export function parseGitRef(ref: string, host: string = githubHost()): GitRef {
  const at = ref.indexOf("@");

  enforceTrue(at > 0, Error, `not a git ref: ${ref}`);

  return {
    repo: loreRepoOf(ref.slice(0, at), host),
    branch: ref.slice(at + 1),
  };
}

export function valueItem(value: string | number): Item {
  return { kind: "value", ref: String(value), by: STARTED_BY };
}

/** The `started_by` of a run no person or event began: a cron tick or another machine caller (FR-215). */
export function scheduleStart(): Record<"started_by", Item> {
  return { started_by: valueItem("schedule") };
}

/** The `started_by` of a run a signed-in person began: their GitHub numeric id (FR-080). */
export function personStart(githubId: number): Record<"started_by", Item> {
  return { started_by: valueItem(`person:${githubId}`) };
}

/** The `started_by` of a run a GitHub event began: the sender's numeric id, or `event:` when the event names none (FR-210, FR-213). */
export function eventStart(
  senderGithubId: number | undefined,
): Record<"started_by", Item> {
  return { started_by: valueItem(`event:${senderGithubId ?? ""}`) };
}

export function fileItem(blobHash: string): Item {
  return { kind: "file", ref: blobHash, by: STARTED_BY };
}
