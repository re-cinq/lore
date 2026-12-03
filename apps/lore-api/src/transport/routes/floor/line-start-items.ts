// The repository and branches a line start's items name: every git item a branch of the checked repository, and every item that names a repository, by the floor client's own reading, that same repository.
import type { StartRun } from "@re-cinq/lore-shared/floor/floor-client.js";
import {
  floorRepoOf,
  loreRepoOf,
  parseGitRef,
} from "@re-cinq/lore-shared/floor/floor-items.js";
import { readReposOfStart } from "@re-cinq/lore-shared/floor/mirror-refusal.js";
import { isBranchName } from "./line-start-branch.js";
import { refuse, type Refusal } from "./line-start-problem.js";

type StartItems = StartRun["startItems"];

const OWNER_NAME = /^[^/\s]+\/[^/\s]+$/;

/** The first refusal the start items earn: a git item of another repository or with a branch git does not take, or a `pr_url`, `repo` or `*_repo` value naming another repository. Null when every item names `repo` alone. */
export function itemsRefusal(
  startItems: StartItems,
  repo: string,
  host: string,
): Refusal | null {
  return (
    gitItemsRefusal(startItems, repo, host) ??
    namedReposRefusal(startItems, repo, host)
  );
}

function gitItemsRefusal(
  startItems: StartItems,
  repo: string,
  host: string,
): Refusal | null {
  const refs = Object.values(startItems)
    .filter(({ kind }) => kind === "git")
    .map(({ ref }) => ref);

  if (!refs.every((ref) => gitRepoOf(ref, host) === repo)) {
    return refuse(
      "invalid_body",
      "Every git start item must name the repository the line starts on.",
    );
  }

  return refs.every((ref) => isBranchName(parseGitRef(ref, host).branch))
    ? null
    : refuse("invalid_body", BAD_BRANCH);
}

const BAD_BRANCH =
  "Every git start item must name a branch git takes, as <host>/owner/name@branch.";

/** Every repository the value items name, read as the floor client reads them before a start (`reposOfStart`), compared in lower case; the git items are checked above. A `pr_url` that client and Lore's stations do not read as a pull request address on `host` (`https://<host>/owner/name/pull/<n>`, scheme and host as written there) names none Lore can check, so it is refused too. Lore's own service stations act on these items with Lore's App, whatever the run's credential. */
function namedReposRefusal(
  startItems: StartItems,
  repo: string,
  host: string,
): Refusal | null {
  const values = Object.fromEntries(
    Object.entries(startItems).filter(
      ([, startItem]) => startItem.kind !== "git",
    ),
  );
  const named = readReposOfStart({ startItems: values }, host);

  return named?.every((name) => name.toLowerCase() === repo)
    ? null
    : refuse(
        "invalid_body",
        "Every start item that names a repository (pr_url, repo or a name ending in _repo) must name the repository the line starts on, and pr_url must be a pull request address on this GitHub host.",
      );
}

/** The lowercased `owner/name` a git ref (`host/owner/name@branch`, or its `https://` form) names, or null for a ref `parseGitRef` refuses or one on another host. The part before the first `@` goes through `ownerNameOf`'s round trip, which `parseGitRef`'s own repository reading does not make. */
function gitRepoOf(ref: string, host: string): string | null {
  const at = ref.indexOf("@");

  return at > 0 ? ownerNameOf(ref.slice(0, at), host) : null;
}

/** The lowercased `owner/name` of `<host>/owner/name` or `https://<host>/owner/name`, or null for anything else: the round trip refuses another host whose name merely ends in this one. */
export function ownerNameOf(repo: string, host: string): string | null {
  const lowered = repo.toLowerCase();
  const ownerName = loreRepoOf(lowered, host);
  const asFloorNamesIt = lowered.replace(/^https:\/\//, "");

  return OWNER_NAME.test(ownerName) &&
    floorRepoOf(ownerName, host) === asFloorNamesIt
    ? ownerName
    : null;
}
