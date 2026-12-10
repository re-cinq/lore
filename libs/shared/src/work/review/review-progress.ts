import type { IssueCollection } from "../../outbound/project/issues/issues.js";
import type {
  PullRef,
  IssueComment,
} from "../../outbound/project/pulls/pull-requests-port.js";

export const REVIEW_PROGRESS_MARKER = "<!-- lore:shadow-review-progress:v1 ";

export interface ReviewProgressProject {
  pulls: {
    get(number: number): Promise<Pick<PullRef, "state" | "headSha"> | null>;
  };
  issues: Pick<IssueCollection, "listComments" | "updateComment"> & {
    comment(number: number, body: string): Promise<unknown>;
  };
}

type ProgressVersion = {
  runId: string;
  startedAt: number;
  stage: number;
};

export type ReviewProgress = ProgressVersion & {
  prNumber: number;
  headSha: string;
  appLogin: string;
  body: string;
  /** Keyed block; sections of one run on one head merge into a single comment. */
  section?: string;
};

/** The caller serializes publishers for a PR. The current head is read immediately before a write. */
export async function publishReviewProgress(
  { pulls, issues }: ReviewProgressProject,
  progress: ReviewProgress,
  signal?: AbortSignal,
): Promise<void> {
  const existing = await findOwned(issues, progress);
  const body = nextBody(existing, progress);

  if (body === undefined || existing?.body === body) {
    return;
  }
  const pull = await pulls.get(progress.prNumber);

  signal?.throwIfAborted();

  if (matchesOpenHead(pull, progress.headSha)) {
    await writeProgress(issues, progress, body, existing);
  }
}

function matchesOpenHead(
  pull: Pick<PullRef, "state" | "headSha"> | null,
  headSha: string,
): boolean {
  return pull?.state === "open" && pull.headSha === headSha;
}

/** Returns undefined when the write must be dropped (a newer run or stage owns it). */
function nextBody(
  existing: IssueComment | undefined,
  progress: ReviewProgress,
): string | undefined {
  const version = existing && versionOf(existing.body);

  if (version && version.runId !== progress.runId) {
    return precedes(version, progress) ? bodyOf(progress) : undefined;
  }

  return sameRunBody(existing, version, progress);
}

function sameRunBody(
  existing: IssueComment | undefined,
  version: ProgressVersion | undefined,
  progress: ReviewProgress,
): string | undefined {
  const { section } = progress;

  if (!section) {
    return version && !precedes(version, progress)
      ? undefined
      : markedBody(progress);
  }

  return existing && version
    ? mergedBody(existing.body, version, { ...progress, section })
    : bodyOf(progress);
}

function bodyOf(progress: ReviewProgress): string {
  const { section } = progress;

  return markedBody(
    section ? { ...progress, body: sectionBlock(section, progress) } : progress,
  );
}

function mergedBody(
  existingBody: string,
  version: ProgressVersion,
  progress: ReviewProgress & { section: string },
): string | undefined {
  const sections = existingSections(existingBody, version);

  if ((sections.get(progress.section)?.stage ?? -1) > progress.stage) {
    return undefined;
  }
  sections.set(progress.section, progress);
  const blocks = [...sections].map(([name, block]) =>
    sectionBlock(name, block),
  );

  return markedBody({
    ...progress,
    startedAt: version.startedAt,
    stage: Math.max(progress.stage, version.stage),
    body: blocks.join("\n\n"),
  });
}

/** A body written without sections is kept whole as the "progress" section, so a keyed write beside it loses nothing. */
function existingSections(
  existingBody: string,
  version: ProgressVersion,
): Sections {
  const sections = sectionsOf(existingBody);

  if (sections.size === 0) {
    sections.set("progress", {
      stage: version.stage,
      body: existingBody.slice(existingBody.indexOf("\n") + 1),
    });
  }

  return sections;
}

function sectionBlock(
  name: string,
  { stage, body }: { stage: number; body: string },
): string {
  return `<!-- lore:section ${name} ${stage} -->\n${defused(body)}\n<!-- /lore:section ${name} -->`;
}

/** Quoted text may carry whole section blocks, which are dropped, and stray markers, which a zero-width space defuses. */
function defused(body: string): string {
  return body
    .replace(QUOTED_BLOCK, "")
    .replace(/<!--(\s*)(\/?lore:section)/g, "<!--$1\u200b$2");
}

const QUOTED_BLOCK =
  /<!-- lore:section ([a-zA-Z0-9_.-]+) \d+ -->[\s\S]*?<!-- \/lore:section \1 -->\n?/g;

const SECTION_BLOCK =
  /^<!-- lore:section ([a-zA-Z0-9_.-]+) (\d+) -->\n([\s\S]*?)\n<!-- \/lore:section \1 -->$/gm;

type Sections = Map<string, { stage: number; body: string }>;

function sectionsOf(body: string): Sections {
  const sections: Sections = new Map();

  for (const [, name, stage, text] of body.matchAll(SECTION_BLOCK)) {
    sections.set(name, { stage: Number(stage), body: text });
  }

  return sections;
}

function markedBody({ runId, startedAt, stage, body }: ReviewProgress): string {
  return `${REVIEW_PROGRESS_MARKER}${runId} ${startedAt} ${stage} -->\n${body}`;
}

async function findOwned(
  issues: ReviewProgressProject["issues"],
  { prNumber, appLogin }: ReviewProgress,
): Promise<IssueComment | undefined> {
  const comments = await issues.listComments(prNumber);

  return comments.find(
    ({ user, body }) =>
      user.toLowerCase() === appLogin.toLowerCase() && versionOf(body),
  );
}

async function writeProgress(
  issues: ReviewProgressProject["issues"],
  progress: ReviewProgress,
  body: string,
  existing: IssueComment | undefined,
): Promise<void> {
  if (existing) {
    await issues.updateComment(existing.id, body);

    return;
  }

  try {
    await issues.comment(progress.prNumber, body);
  } catch (error) {
    // GitHub may have created the comment before the response was lost.
    if ((await findOwned(issues, progress))?.body !== body) {
      throw error;
    }
  }
}

function versionOf(body: string): ProgressVersion | undefined {
  const header = body.split("\n", 1)[0];
  const match =
    /^<!-- lore:shadow-review-progress:v1 ([a-zA-Z0-9-]+) (\d+) (\d+) -->$/.exec(
      header,
    );

  if (match) {
    const [, runId, startedAt, stage] = match;

    return { runId, startedAt: Number(startedAt), stage: Number(stage) };
  }
}

function precedes(current: ProgressVersion, next: ProgressVersion): boolean {
  if (current.runId === next.runId) {
    return current.stage <= next.stage;
  }

  return (
    current.startedAt < next.startedAt ||
    (current.startedAt === next.startedAt && current.runId < next.runId)
  );
}
