import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";

/** The open pull request whose head is the repository's own branch, or undefined when it has none: GitHub is asked for that head's pull requests only, so a fork's branch of the same name never answers. */
export async function openPullOn(
  pulls: { listByHead(branch: string): Promise<PullRef[]> },
  branch: string,
): Promise<PullRef | undefined> {
  return (await pulls.listByHead(branch)).find((pull) => pull.state === "open");
}
