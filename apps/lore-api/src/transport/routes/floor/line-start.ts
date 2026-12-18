// Decides a line start an outside service asks for: the run's starter is the author of the GitHub issue the start names, never the caller's word.
import {
  isFloorProblem,
  type StartRun,
  type StartedRun,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import { secretEquals } from "@re-cinq/lore-shared/lib/secret-equals.js";
import { githubHost } from "@re-cinq/lore-shared/github-host.js";
import { reviewBelowWriteOn } from "@re-cinq/lore-shared/loops/review-below-write.js";
import {
  eventStart,
  floorRepoOf,
} from "@re-cinq/lore-shared/floor/floor-items.js";
import {
  inAnyScope,
  ownLineFloorId,
} from "../../../work/pack/repo-line-ids.js";
import { WRITE_LEVELS } from "./git-credential-starter-gate.js";
import type { RecordedRunStart, RepoRecord } from "./git-credential-deps.js";
import { readStart, type AskedStart } from "./line-start-body.js";
import { refuse, type Problem, type Refusal } from "./line-start-problem.js";
import { lineIdRefusal, type LineIdDeps } from "./line-start-line-id.js";
import {
  commentLineRefusal,
  commentStarterOf,
  noticeCommentStart,
} from "./line-start-comment.js";
import { answerGithubUnavailable, fromGithub } from "./line-start-github.js";
import type { IssueCommentFacts } from "@re-cinq/lore-shared/project/lib/github-port.js";

export { LineStartBody } from "./line-start-body.js";
export type { Problem } from "./line-start-problem.js";

/** What GitHub says of the issue or pull request a start names: whether it is open, and its author's numeric id. */
export interface IssueStarter {
  open: boolean;
  githubId: number | null;
}

export interface LineStartAudit {
  repo: string;
  line: string;
  issue: number;
  starterGithubId: number;
  runId: string;
  /** The comment whose author started the run, when the start named one. */
  comment?: string;
}

/** Which lines of the floor belong to which repository, as far as a start needs to tell. */
export interface LineOwners {
  /** The short names of the lines the starting repository's last sync lists. */
  listed: string[];
  /** The id scopes (`repoScopeOf`) of every other onboarded repository. */
  otherScopes: string[];
  /** The listed lines the floor holds as the starting repository's own version of a line below: each starts under that line's own id. */
  ownVersions: string[];
}

export interface LineStartDeps extends LineIdDeps {
  tokens: string[];
  /** Lowercased `owner/name` of every repository an outside service may start lines on. */
  repos: string[];
  lineOwners(repo: string): Promise<LineOwners>;
  floorConfigured: boolean;
  isOnboarded(repo: string): Promise<boolean>;
  repoRecord(repo: string): Promise<RepoRecord | null>;
  /** The one place that decides who the starter is; null when GitHub has no such issue. */
  starterOf(repo: string, issue: number): Promise<IssueStarter | null>;
  permissionOf(repo: string, userId: number): Promise<string>;
  isLoreApp(repo: string, userId: number): Promise<boolean>;
  /** One issue comment; null only when GitHub has none of that id. */
  commentOf(repo: string, commentId: number): Promise<IssueCommentFacts | null>;
  /** How many days old a comment may be when it starts a line. */
  commentDays: number;
  now(): Date;
  /** Writes a comment on the issue. */
  notice(repo: string, issue: number, body: string): Promise<void>;
  start(lineId: string, starting: StartRun): Promise<StartedRun>;
  runStart(runId: string): Promise<RecordedRunStart | null>;
  audit(entry: LineStartAudit): Promise<void>;
}

export type LineStartResult =
  { code: 200; body: StartedRun } | { code: number; body: Problem };

/** Checks the caller, the body, the repository, the line and the issue's author in that order, and starts the line only when each passes. Returns every refusal; throws only what neither GitHub nor the floor answered. */
export async function handleLineStart(
  deps: LineStartDeps,
  bearer: string,
  lineId: string,
  body: unknown,
): Promise<LineStartResult> {
  const unauthorized = bearerRefusal(deps.tokens, bearer);

  if (unauthorized) {
    return unauthorized;
  }
  const asked = readStart(body, githubHost());

  if ("code" in asked) {
    return asked;
  }
  const line = await lineOfStart(deps, asked, lineId);

  return "code" in line ? line : decideStarter(deps, line.floorId, asked);
}

/** An empty bearer is refused even where no token is configured. The route asks this before it reads the body, and the decision asks it again. */
export function bearerRefusal(
  tokens: string[],
  bearer: string,
): Refusal | null {
  const accepted =
    bearer.length > 0 && tokens.some((token) => secretEquals(bearer, token));

  return accepted
    ? null
    : refuse(
        "unauthorized",
        "The bearer is not a line-start token this deployment accepts.",
      );
}

/** In order: a floor is configured, the repository is on the list and onboarded, the line may be started, and, for a start from a comment, is the pack's; then the floor id to start. */
async function lineOfStart(
  deps: LineStartDeps,
  { repo, comment }: AskedStart,
  lineId: string,
): Promise<{ floorId: string } | Refusal> {
  const denied =
    placeRefusal(deps, repo) ??
    ((await deps.isOnboarded(repo))
      ? null
      : refuse(
          "repo_not_onboarded",
          "The repository is not onboarded to Lore.",
        )) ??
    (await lineIdRefusal(deps, lineId)) ??
    (await commentLineRefusal(deps.packLines, lineId, comment));

  return denied ?? floorIdOf(deps, repo, lineId);
}

function placeRefusal(deps: LineStartDeps, repo: string): Refusal | null {
  if (!deps.floorConfigured) {
    return refuse("no_floor", "No floor is configured to start the line on.");
  }

  return deps.repos.some((allowed) => allowed.toLowerCase() === repo)
    ? null
    : refuse(
        "repo_not_allowed",
        "The repository is not on the list of repositories an outside service may start lines on.",
      );
}

/** A line of the starting repository named by its short name or its full id, or any other line the route may start; a line of another repository is refused. */
async function floorIdOf(
  deps: LineStartDeps,
  repo: string,
  lineId: string,
): Promise<{ floorId: string } | Refusal> {
  const { listed, otherScopes, ownVersions } = await deps.lineOwners(repo);

  if (ownVersions.includes(lineId)) {
    return { floorId: lineId };
  }
  const own = ownLineFloorId(repo, listed, lineId);

  if (own) {
    return { floorId: own };
  }

  return inAnyScope(lineId, otherScopes)
    ? refuse(
        "line_not_allowed",
        "The line belongs to another repository, which alone may start it.",
      )
    : { floorId: lineId };
}

async function decideStarter(
  deps: LineStartDeps,
  lineId: string,
  asked: AskedStart,
): Promise<LineStartResult> {
  const starter = await starterAllowed(deps, asked).catch(
    answerGithubUnavailable,
  );

  return typeof starter === "number"
    ? startAndAudit(deps, lineId, asked, starter)
    : starter;
}

/** The starter's GitHub id when they may start the line, else the refusal: the comment's author when the start names a comment, else the issue's. */
async function starterAllowed(
  deps: LineStartDeps,
  asked: AskedStart,
): Promise<number | Refusal> {
  const issue = await fromGithub(deps.starterOf(asked.repo, asked.issue));
  const starter =
    asked.comment && issue?.open
      ? await commentStarterOf(deps, asked, asked.comment.id)
      : authorOf(issue);

  if (isRefusal(starter)) {
    return starter;
  }

  return (await authorRefusal(deps, asked, starter)) ?? starter;
}

function isRefusal(starter: number | Refusal): starter is Refusal {
  return typeof starter !== "number";
}

function authorOf(starter: IssueStarter | null): number | Refusal {
  if (starter === null) {
    return refuse(
      "issue_not_found",
      "GitHub has no issue or pull request of that number on the repository.",
    );
  }

  if (!starter.open) {
    return refuse("issue_closed", "The issue or pull request is closed.");
  }

  return (
    starter.githubId ??
    refuse(
      "starter_below_write",
      "The issue's author has no GitHub id to check access for.",
    )
  );
}

async function authorRefusal(
  deps: LineStartDeps,
  { repo, comment }: AskedStart,
  author: number,
): Promise<Refusal | null> {
  if (await fromGithub(deps.isLoreApp(repo, author))) {
    return refuse(
      "starter_below_write",
      `The ${comment ? "comment was written" : "issue was opened"} by Lore's own App, which starts no line for an outside service.`,
    );
  }

  return (await authorMayStart(deps, repo, author))
    ? null
    : refuse(
        "starter_below_write",
        `The ${comment ? "comment" : "issue"}'s author has no write access to the repository.`,
      );
}

/** Write access or above, or any author where the repository's `review_below_write` is on. */
async function authorMayStart(
  deps: LineStartDeps,
  repo: string,
  author: number,
): Promise<boolean> {
  if (WRITE_LEVELS.has(await fromGithub(deps.permissionOf(repo, author)))) {
    return true;
  }

  return reviewBelowWriteOn((await deps.repoRecord(repo))?.settings);
}

async function startAndAudit(
  deps: LineStartDeps,
  lineId: string,
  asked: AskedStart,
  author: number,
): Promise<LineStartResult> {
  const started = await startOnFloor(deps, lineId, asked, author);

  if (!("run" in started)) {
    return started;
  }
  const unrecorded = await joinedUnrecorded(deps, started);

  if (unrecorded) {
    return unrecorded;
  }
  await deps.audit(auditEntry(asked, lineId, author, started.run.id));
  await noticeCommentStart(deps, asked, lineId, started);

  return { code: 200, body: started };
}

/** Starts the line on the checked repository, in the floor's spelling, with the author as `started_by` and nothing else the caller sent beside its start items; a floor refusal is answered with the floor's own status, title and detail, unless it refuses Lore itself. */
function startOnFloor(
  deps: LineStartDeps,
  lineId: string,
  { repo, starting }: AskedStart,
  author: number,
): Promise<StartedRun | Refusal> {
  return deps
    .start(lineId, {
      repo: floorRepoOf(repo),
      startItems: { ...starting.startItems, ...eventStart(author) },
    })
    .catch(answerFloorProblem);
}

/** The floor refusing Lore's own service token says nothing to the caller about its start, so it is thrown on with any other failure. */
const LORE_NOT_ADMITTED = new Set([401, 403]);

function answerFloorProblem(error: unknown): Promise<Refusal> {
  if (!isFloorProblem(error) || LORE_NOT_ADMITTED.has(error.status)) {
    return Promise.reject(error);
  }

  return Promise.resolve({
    code: error.status,
    body: {
      type: "about:blank",
      title: error.title,
      status: error.status,
      detail: error.detail ?? error.title,
    },
  });
}

/** A joined run's starter is whoever opened it; one Lore holds no recorded start of cannot be vouched for. */
async function joinedUnrecorded(
  deps: LineStartDeps,
  started: StartedRun,
): Promise<Refusal | null> {
  if (!started.joined || (await deps.runStart(started.run.id)) !== null) {
    return null;
  }

  return refuse(
    "run_not_recorded",
    "The floor joined an open run that Lore holds no recorded start of.",
  );
}

function auditEntry(
  { repo, issue, comment }: AskedStart,
  line: string,
  starterGithubId: number,
  runId: string,
): LineStartAudit {
  return {
    repo,
    line,
    issue,
    starterGithubId,
    runId,
    ...(comment ? { comment: comment.url } : {}),
  };
}
