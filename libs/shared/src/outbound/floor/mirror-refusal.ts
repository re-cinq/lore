// A repository another repo names as its public mirror gets no assembly-line run: a start whose repository is one is refused before the floor sees it.
import type { FloorClient, Item, StartRun } from "@re-cinq/floor-client";
import { enforceTrue } from "../../lib/enforce.js";
import { githubHost } from "../../domain/github-host.js";
import { parsePullRequestUrl } from "@re-cinq/lore-sdk/station";
import { loreRepoOf, parseGitRef } from "./floor-items.js";

/** The `full_name` of the repo that publishes to `repo`, or null when nobody does. */
export type MirrorOwnerOf = (repo: string) => Promise<string | null>;

const PULL_REQUEST_ARGUMENT = "pr_url";
const REPO_ARGUMENT = /(^|_)repo$/;

/** Thrown for a start on a mirror, so a caller can tell it from a floor that failed; it names its own retry budget, since asking again changes nothing. */
export class MirrorRefusal extends Error {
  readonly maxAttempts = 1;
}

/** Every repository a start names on `host`: its `repo`, each git item, each `repo` or `*_repo` value and the pull request url. Throws for a git item that is no ref and a `pr_url` that is no pull request address on `host`. */
export function reposOfStart(
  starting: StartRun,
  host: string = githubHost(),
): string[] {
  const named = Object.entries(starting.startItems).flatMap(
    ([name, startItem]) => reposOfItem(name, startItem, host),
  );
  const own = starting.repo ? [loreRepoOf(starting.repo, host)] : [];

  return [...new Set([...own, ...named])];
}

/** `reposOfStart`, answering null where it would throw: for a caller that refuses such a start rather than fails on it. */
export function readReposOfStart(
  starting: StartRun,
  host: string = githubHost(),
): string[] | null {
  try {
    return reposOfStart(starting, host);
  } catch {
    return null;
  }
}

function reposOfItem(name: string, startItem: Item, host: string): string[] {
  if (startItem.kind === "git") {
    return [parseGitRef(startItem.ref, host).repo];
  }

  if (startItem.kind !== "value") {
    return [];
  }

  if (name === PULL_REQUEST_ARGUMENT) {
    return [parsePullRequestUrl(startItem.ref, host).repo];
  }

  return REPO_ARGUMENT.test(name) ? [startItem.ref] : [];
}

export function withMirrorRefusal(
  client: FloorClient,
  ownerOf: MirrorOwnerOf,
): FloorClient {
  return {
    ...client,
    lines: {
      ...client.lines,
      start: async (lineId, starting) => {
        await refuseMirrors(ownerOf, starting);

        return client.lines.start(lineId, starting);
      },
    },
  };
}

async function refuseMirrors(
  ownerOf: MirrorOwnerOf,
  starting: StartRun,
): Promise<void> {
  const repos = reposOfStart(starting);
  const owners = await Promise.all(repos.map((repo) => ownerOf(repo)));
  const mirrored = repos.findIndex((_, index) => owners[index] !== null);

  enforceTrue(
    mirrored === -1,
    MirrorRefusal,
    `${repos[mirrored]} is the public mirror of ${owners[mirrored]}: the floor starts nothing for it`,
  );
}
