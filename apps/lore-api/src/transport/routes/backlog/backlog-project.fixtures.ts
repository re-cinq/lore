// A repository Project for the implementation loop's route tests: the issue and pull request reads a test hands in, shaped like the Project's own collections, bound to its ports.
import type { Project } from "@re-cinq/lore-shared";
import { loopProject, ONBOARDED } from "../loops/loop-project.fixtures.js";

export interface IssueDoubles {
  list?: (filter: unknown) => Promise<unknown[]>;
  get?: (number: number) => Promise<unknown>;
  openBlockers?: (number: number) => Promise<number[]>;
}

interface PullDoubles {
  list?: () => Promise<unknown[]>;
}

export function backlogProject({
  issues = {},
  pulls = {},
}: {
  issues?: IssueDoubles;
  pulls?: PullDoubles;
}): Project {
  return loopProject(
    ONBOARDED,
    { list: () => pulls.list?.() },
    {
      listIssues: (_repo: string, filter: unknown) => issues.list?.(filter),
      getIssue: (_repo: string, number: number) => issues.get?.(number),
      listOpenBlockers: (_repo: string, number: number) =>
        issues.openBlockers?.(number),
    },
  );
}
