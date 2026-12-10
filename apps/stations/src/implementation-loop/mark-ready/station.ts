// Hands a finished ticket's pull request to its reviewers: the title and description the ready-for-review agent wrote replace the ones the draft opened under, completed with any section of the repository's template the agent left out, and the pull request leaves draft, which is what starts the code review.

import { parsePullRequestUrl } from "@re-cinq/lore-sdk/station";
import { githubHost } from "@re-cinq/lore-shared/github-host.js";
import {
  type Brief,
  defineStation,
  type Handle,
  type RunningStation,
  type Tools,
} from "@re-cinq/floor-station";
import { clampPrTitle, mapWithLimit, prFooter } from "@re-cinq/lore-shared";
import { errorMessage } from "@re-cinq/lore-shared/lib/error-classify.js";
import { optionalNeedText } from "../../domain/need-text.js";
import { projectFor } from "../../outbound/project-boot.js";
import {
  findPullRequestTemplate,
  requiredSections,
  withSections,
} from "../pr-sections.js";
import {
  findRottenAnchors,
  formatAnchorRotComment,
  type RottenAnchor,
  targetsToRead,
} from "./anchor-rot.js";

export interface MarkReadyPulls {
  update(
    number: number,
    fields: { title?: string; body?: string },
  ): Promise<unknown>;
  markReady(number: number): Promise<void>;
  listFiles(number: number): Promise<string[]>;
  get(number: number): Promise<{ headSha?: string; branch: string } | null>;
  comment(number: number, body: string): Promise<void>;
}

/** Reads a file of the repository at a ref; null when it does not exist there. */
export interface MarkReadyRepo {
  read(path: string, ref?: string): Promise<string | null>;
  tree(ref?: string): Promise<string[]>;
}

export interface MarkReadyDeps {
  pulls(repo: string): Promise<MarkReadyPulls>;
  /** The repository's pull request template on its default branch, or null when it has none. */
  template(repo: string): Promise<string | null>;
  repo(repo: string): Promise<MarkReadyRepo>;
}

const productionDeps: MarkReadyDeps = {
  pulls: async (repo) => (await projectFor(repo)).pulls,
  template: async (repo) =>
    findPullRequestTemplate((await projectFor(repo)).repo),
  repo: async (repo) => (await projectFor(repo)).repo,
};

const BODY = "pr_body";

/** What the agent may have written; each is absent when it wrote none. */
type ReadyNeeds = Partial<
  Record<"pr_body" | "pr_title" | "issue_number" | "issue_coverage", string>
> & { pr_url: string; task_id: string };

export function markReadyHandle(deps: MarkReadyDeps): Handle {
  return async (brief, tools) => {
    const ready = brief.needs as ReadyNeeds;
    const { repo, prNumber } = parsePullRequestUrl(ready.pr_url, githubHost());

    try {
      const pulls = await deps.pulls(repo);
      const rewrite = await rewriteFor(deps, repo, brief.needs, tools);

      if (Object.keys(rewrite).length > 0) {
        await pulls.update(prNumber, rewrite);
      }
      await checkAnchorRot(deps, repo, pulls, prNumber);
      await pulls.markReady(prNumber);

      return { outcome: "success" };
    } catch (err) {
      return { outcome: "failed", error: errorMessage(err) };
    }
  };
}

/** Posts one comment listing the `#Lnn` anchors in the PR's changed markdown that no longer land on a live line. Visibility only: a failure is logged and never stops the flip. */
async function checkAnchorRot(
  deps: MarkReadyDeps,
  repo: string,
  pulls: MarkReadyPulls,
  prNumber: number,
): Promise<void> {
  try {
    const rotten = await rotInChangedMarkdown(deps, repo, pulls, prNumber);

    if (rotten.length > 0) {
      await pulls.comment(prNumber, formatAnchorRotComment(rotten));
    }
  } catch (err) {
    console.warn(
      `anchor-rot check failed for ${repo}#${prNumber}: ${errorMessage(err)}`,
    );
  }
}

async function rotInChangedMarkdown(
  deps: MarkReadyDeps,
  repo: string,
  pulls: MarkReadyPulls,
  prNumber: number,
): Promise<RottenAnchor[]> {
  const changed = (await pulls.listFiles(prNumber)).filter((file) =>
    file.endsWith(".md"),
  );
  const pull = changed.length > 0 ? await pulls.get(prNumber) : null;

  const ref = pull === null ? "" : (pull.headSha ?? pull.branch);

  if (!ref) {
    return [];
  }

  return rotAt(await deps.repo(repo), ref, changed);
}

async function rotAt(
  source: MarkReadyRepo,
  ref: string,
  changed: string[],
): Promise<RottenAnchor[]> {
  const exists = new Set(await source.tree(ref));
  const docContents = await readFiles(source, ref, changed);
  const docs = [...docContents].map(([path, content]) => ({ path, content }));
  const targets = targetsToRead(docs, exists).filter(
    (path) => !docContents.has(path),
  );
  const targetContents = await readFiles(source, ref, targets);

  return findRottenAnchors(docs, {
    exists,
    contents: new Map([...docContents, ...targetContents]),
  });
}

const ANCHOR_READ_LIMIT = 8;

/** The files that exist at the ref, read a few at a time; a path that reads as null is left out. */
async function readFiles(
  source: MarkReadyRepo,
  ref: string,
  paths: string[],
): Promise<Map<string, string>> {
  const contents = await mapWithLimit(paths, ANCHOR_READ_LIMIT, (path) =>
    source.read(path, ref),
  );

  return new Map(
    paths.flatMap((path, i) => {
      const content = contents[i];

      return content === null ? [] : [[path, content] as const];
    }),
  );
}

/** What the agent wrote, read from the bag, against the repository's template. */
async function rewriteFor(
  deps: MarkReadyDeps,
  repo: string,
  needs: Brief["needs"],
  tools: Tools,
): Promise<{ title?: string; body?: string }> {
  const [prose, template] = await Promise.all([
    optionalNeedText(needs, tools, BODY),
    deps.template(repo),
  ]);

  return rewriteOf(needs as ReadyNeeds, prose, template);
}

/** The fields to rewrite. The description is completed with the template's sections it lacks, and the footer is rebuilt with it, because rewriting a body with prose alone would drop the `Closes` and `Lore-Task` lines the draft opened with. */
function rewriteOf(
  ready: ReadyNeeds,
  prose: string,
  template: string | null,
): { title?: string; body?: string } {
  const title = ready.pr_title?.trim();

  return {
    ...(title ? { title: clampPrTitle(title) } : {}),
    ...(prose
      ? {
          body:
            withSections(prose, requiredSections(template)) + footerOf(ready),
        }
      : {}),
  };
}

function footerOf(ready: ReadyNeeds): string {
  return prFooter({
    issueNumber: Number(ready.issue_number) || null,
    taskId: ready.task_id,
    coverage: ready.issue_coverage === "partial" ? "partial" : "full",
  });
}

export function startMarkReadyStation(): RunningStation {
  return defineStation("loop-mark-ready", markReadyHandle(productionDeps));
}
