// Collects what a repository's next release carries on the external floor (specs/scheduled-releases): the head of the default branch is pinned, and what merged and closed since the last version tag leaves as the file the release agent reads. A newest tag Lore holds no record of was pushed by hand, and the run records that release instead.
import {
  defineStation,
  type Handle,
  type RunningStation,
} from "@re-cinq/floor-station";
import { errorMessage } from "@re-cinq/lore-shared";
import type { ChangelogChange } from "@re-cinq/lore-shared/models/changelog-week.js";
import type { ClosedWork } from "@re-cinq/lore-shared/changelog/changelog-week.js";
import { releaseChanges } from "@re-cinq/lore-shared/release/release-changes.js";
import type { TagEntry } from "@re-cinq/lore-shared/github-entries.js";
import { collectDeps } from "../deps.js";
import {
  handTaggedRelease,
  previousRelease,
  type ReleaseRange,
  releaseFile,
  releaseValues,
} from "./release-collected.js";

export interface CommitAt {
  sha: string;
  /** ISO committer time. */
  committedAt: string;
}

export interface ReleaseCollectDeps {
  head(repo: string): Promise<CommitAt>;
  /** The public mirror the repository publishes to, whose tags hold the releases made before it did; null when it names none. */
  mirror(repo: string): Promise<string | null>;
  tags(repo: string): Promise<TagEntry[]>;
  /** The version of the newest release Lore stored for the repository, null when it stored none. */
  recordedVersion(repo: string): Promise<string | null>;
  commit(repo: string, sha: string): Promise<CommitAt>;
  closedWork(repo: string, bounds: { from: string }): Promise<ClosedWork>;
}

export const NOT_A_RELEASE =
  "the run carries no repository: release_repo is needed";

const BEGINNING = new Date(0).toISOString();

/** `empty` when the last tag already sits on the head or nothing merged or closed since it; nothing is produced then. A tag pushed by hand is adopted: `adopted_tag` names it and the range ends at its commit. */
export function releaseCollectHandle(deps: ReleaseCollectDeps): Handle {
  return async (brief, tools) => {
    const { release_repo: repo } = brief.needs;

    if (typeof repo !== "string") {
      return { outcome: "failed", error: NOT_A_RELEASE };
    }

    try {
      const collected = await collectRelease(deps, repo);

      if (collected === null) {
        return { outcome: "empty" };
      }
      const file = releaseFile({ ...collected.release, repo, ...collected });

      await tools.produce("release_changes", Buffer.from(file));

      return { outcome: "success", produced: producedOf(collected) };
    } catch (err) {
      return { outcome: "failed", error: errorMessage(err) };
    }
  };
}

interface CollectedRelease {
  release: ReleaseRange & { sha: string };
  changes: ChangelogChange[];
  adoptedTag?: string;
}

function producedOf({
  release,
  adoptedTag,
}: CollectedRelease): Record<string, string> {
  return {
    ...releaseValues(release),
    ...(adoptedTag ? { adopted_tag: adoptedTag } : {}),
  };
}

async function collectRelease(
  deps: ReleaseCollectDeps,
  repo: string,
): Promise<CollectedRelease | null> {
  const [tags, recorded] = await Promise.all([
    releaseTags(deps, repo),
    deps.recordedVersion(repo),
  ]);
  const adopted = handTaggedRelease(tags, recorded);

  if (adopted !== null) {
    return adoptRelease(deps, repo, { adopted, tags });
  }
  const head = await deps.head(repo);
  const previous = previousRelease(tags);

  if (previous?.sha === head.sha) {
    return null;
  }
  const collected = await collectRange(deps, repo, { previous, head });

  return collected.changes.length === 0 ? null : collected;
}

async function adoptRelease(
  deps: ReleaseCollectDeps,
  repo: string,
  { adopted, tags }: { adopted: TagEntry; tags: TagEntry[] },
): Promise<CollectedRelease> {
  const earlier = tags.filter((tag) => tag.name !== adopted.name);
  const collected = await collectRange(deps, repo, {
    previous: previousRelease(earlier),
    head: await deps.commit(repo, adopted.sha),
  });

  return { ...collected, adoptedTag: adopted.name };
}

async function collectRange(
  deps: ReleaseCollectDeps,
  repo: string,
  { previous: tag, head }: { previous: TagEntry | null; head: CommitAt },
): Promise<CollectedRelease> {
  const previous = tag && (await deps.commit(repo, tag.sha));
  const work = await deps.closedWork(repo, {
    from: previous?.committedAt ?? BEGINNING,
  });
  const range = rangeOf(work, { tag, previous, head });
  const window = { since: range.rangeFrom, until: range.rangeTo };

  return {
    release: { sha: head.sha, ...range },
    changes: releaseChanges(work, window),
  };
}

function rangeOf(
  work: ClosedWork,
  ends: { tag: TagEntry | null; previous: CommitAt | null; head: CommitAt },
): ReleaseRange {
  return {
    previousTag: ends.tag?.name ?? null,
    rangeFrom: ends.previous && landedAt(ends.previous, work),
    rangeTo: landedAt(ends.head, work),
  };
}

/** When a commit reached the branch: the merge time of the pull request whose merge made it, which GitHub records up to seconds after the commit's own time, or else that time. A range bounded by the commit's time alone leaves the pull request that made a release's commit out of that release. */
function landedAt(commit: CommitAt, { merged }: ClosedWork): string {
  const mergedAt = merged.find(
    (pull) => pull.mergeSha === commit.sha,
  )?.mergedAt;

  return mergedAt !== undefined &&
    Date.parse(mergedAt) > Date.parse(commit.committedAt)
    ? mergedAt
    : commit.committedAt;
}

async function releaseTags(
  deps: ReleaseCollectDeps,
  repo: string,
): Promise<TagEntry[]> {
  const mirror = await deps.mirror(repo);
  const owners = mirror === null ? [repo] : [repo, mirror];
  const tags = await Promise.all(owners.map((owner) => deps.tags(owner)));

  return tags.flat();
}

export function startReleaseCollectStation(): RunningStation {
  return defineStation("release-collect", releaseCollectHandle(collectDeps()));
}
