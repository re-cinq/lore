// The board's open issues, held per repository for 30 seconds: the one read of the implementation loop's sections the route caches.
import {
  PRIORITY_LABELS,
  type IssueRef,
  type Project,
} from "@re-cinq/lore-shared";
import { memoizeWithTtl } from "../../../work/chunks/ttl-memo.js";

type OpenIssues = readonly IssueRef[];

/** The repository's open issues the board shows, read through a cache the route holds. */
export type QueuedIssues = (
  repo: string,
  issues: Project["issues"],
) => Promise<OpenIssues>;

/** How long a repository's queued issues are answered from memory: the board re-reads on every run frame, and a repository with hundreds of open issues takes seconds to list. */
const QUEUED_FRESH_MS = 30_000;

/** Every open issue that carries a priority label, which is every issue the board shows (queued, parked, or a picked ticket's), read once per label and held per repository for 30 seconds. A repository's other open issues are never read: re-cinq/lore has 555, which took five seconds a load. */
export function queuedIssuesReader(): QueuedIssues {
  const byRepo = new Map<string, () => Promise<OpenIssues>>();

  return (repo, issues) => {
    const read =
      byRepo.get(repo) ??
      memoizeWithTtl(() => priorityIssues(issues), QUEUED_FRESH_MS);

    byRepo.set(repo, read);

    return read();
  };
}

/** One read per priority label, since GitHub's label filter asks for all the labels it is given; an issue with two shows once. */
async function priorityIssues(issues: Project["issues"]): Promise<OpenIssues> {
  const lists = await Promise.all(
    PRIORITY_LABELS.map((label) =>
      issues.list({ state: "open", labels: [label] }),
    ),
  );

  return [...new Map(lists.flat().map((i) => [i.number, i])).values()];
}
