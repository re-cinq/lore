// The live wiring of a line start an outside service asks for: its tokens and repositories from the environment, Lore's own lines from the pipeline files it ships, the organisation pack's lines from its last sync, GitHub as the App, Postgres, and the floor through the repository's runs, so every start is recorded.
import type { Pool } from "pg";
import { parse } from "yaml";
import {
  floorConfigured,
  isFloorProblem,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import { loreRepoOf } from "@re-cinq/lore-shared/floor/floor-items.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { IssueRef } from "@re-cinq/lore-shared/project/lib/github-port.js";
import type { PlatformGitHub } from "@re-cinq/lore-shared/project/lib/platform-github.js";
import type {
  FloorRuns,
  RunsOf,
} from "@re-cinq/lore-shared/project/runs/runs.js";
import { unrecordedRunOf } from "@re-cinq/lore-shared/floor/run-starts.js";
import { runsOf } from "../../../outbound/project-boot.js";
import {
  readFloorPipelineFiles,
  type PipelineText,
} from "../../../work/floor/seed-floor-pipelines.js";
import {
  appGithub,
  configuredTokens,
  isOnboarded,
  repoRecordOf,
  runStartOf,
  starterAccessReaders,
} from "./git-credential-deps.js";
import { packManagedNames } from "@re-cinq/lore-shared/project/settings/pack-sync-store.js";
import { NOT_A_MIRROR_SQL } from "@re-cinq/lore-shared/project/settings/settings-sql.js";
import { repoScopeOf } from "../../../work/pack/repo-line-ids.js";
import { commentDaysFrom } from "./line-start-comment.js";
import {
  floorOwnVersions,
  ownVersionsAmong,
  type OwnVersionsOf,
} from "../../../work/pack/repo-lines.js";
import type {
  IssueStarter,
  LineOwners,
  LineStartAudit,
  LineStartDeps,
} from "./line-start.js";

/** The line a shipped pipeline file declares, if it declares one. */
type LineOf = (yamlText: string) => { line?: { id?: unknown } } | null;

export const SHIPPED_LINES = shippedLinesReader();

/** The shortest line-start token taken: the chart refuses a shorter one, and this holds for a Secret made by hand too. */
const MIN_TOKEN_LENGTH = 32;

/** Wires the environment, GitHub, Postgres and the floor for `POST /api/floor/assembly-lines/{lineId}/start`. Reads nothing: Lore's own lines are read only when the decision reaches the line check, and a failed read is thrown there, so no start passes without that check. */
export function liveLineStartDeps(getPool: () => Pool | null): LineStartDeps {
  const pool = getPool();
  const github = appGithub(pool);

  return {
    tokens: liveLineStartTokens(),
    repos: allowedRepos(process.env.LORE_LINE_START_REPOS),
    shippedLines: SHIPPED_LINES,
    floorConfigured: floorConfigured(),
    ...starterAccessReaders(github),
    starterOf: issueStarterOn(github),
    commentOf: (repo, commentId) =>
      github.getIssueCommentStrict(repo, commentId),
    commentDays: commentDaysFrom(process.env.LORE_LINE_START_COMMENT_DAYS),
    now: () => new Date(),
    notice: (repo, issue, body) => github.comment(repo, issue, body),
    ...poolLineStartDeps(pool),
    start: startThroughRuns(runsOf),
  };
}

/** `LORE_LINE_START_TOKEN` as its tokens of at least 32 characters. A shorter one is ignored, and logged once at error level by count, never by value; with none left, every start is refused `401`. */
export function lineStartTokensReader(
  log: (message: string) => void = console.error,
): (stored?: string) => string[] {
  let logged = false;

  return (stored) => {
    const configured = configuredTokens(stored);
    const kept = configured.filter((token) => token.length >= MIN_TOKEN_LENGTH);

    if (kept.length < configured.length && !logged) {
      logged = true;
      log(
        shortTokensMessage(configured.length - kept.length, configured.length),
      );
    }

    return kept;
  };
}

function shortTokensMessage(ignored: number, configured: number): string {
  const refusesAll = ignored === configured ? "; every start is refused" : "";

  return `[line-start] ignoring ${ignored} of the ${configured} tokens in LORE_LINE_START_TOKEN: each must be at least ${MIN_TOKEN_LENGTH} characters${refusesAll}`;
}

const LINE_START_TOKENS = lineStartTokensReader();

/** The line-start tokens this process takes, read from the environment as `liveLineStartDeps` reads them. */
export function liveLineStartTokens(): string[] {
  return LINE_START_TOKENS(process.env.LORE_LINE_START_TOKEN);
}

/** `LORE_LINE_START_REPOS` as lowercased `owner/name` entries; unset allows none. */
export function allowedRepos(stored = ""): string[] {
  return stored
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
}

/** What GitHub says of an issue that decides its starter: open only in the `open` state, and its author's id. */
export function starterFrom(issue: IssueRef): IssueStarter {
  return { open: issue.state === "open", githubId: issue.authorId ?? null };
}

/** The issue read that decides the starter: null only for GitHub's 404 or 410, and any other failure thrown on, so the decision answers it `503 github_unavailable` rather than `404 issue_not_found`. */
export function issueStarterOn(
  github: Pick<PlatformGitHub, "getIssueStrict">,
): LineStartDeps["starterOf"] {
  return async (repo, issue) => {
    const found = await github.getIssueStrict(repo, issue);

    return found ? starterFrom(found) : null;
  };
}

/** The line ids of the shipped pipeline files, read on the first ask and kept; a read that fails, or finds no line, is refused and tried again on the next ask. Only each file's `line.id` is read, so a placeholder the environment leaves unset cannot fail it. */
export function shippedLinesReader(
  read: () => Promise<PipelineText[]> = readFloorPipelineFiles,
  lineOf: LineOf = (yamlText) => parse(yamlText) as ReturnType<LineOf>,
): () => Promise<ReadonlySet<string>> {
  let kept: Promise<ReadonlySet<string>> | null = null;

  return () => {
    kept ??= lineIdsOf(read, lineOf).catch((error: unknown) => {
      kept = null;
      throw error;
    });

    return kept;
  };
}

async function lineIdsOf(
  read: () => Promise<PipelineText[]>,
  lineOf: LineOf,
): Promise<ReadonlySet<string>> {
  const ids = new Set(
    (await read()).flatMap((file) => lineIdOf(lineOf(file.text))),
  );

  enforceTrue(
    ids.size > 0,
    Error,
    "no shipped pipeline file names a line, so Lore's own lines cannot be told apart",
  );

  return ids;
}

function lineIdOf(document: ReturnType<LineOf>): string[] {
  const id = document?.line?.id;

  return typeof id === "string" && id.length > 0 ? [id] : [];
}

/** Starts through the repository's runs, whose client records the start and refuses a mirror; a floor that has no such line is answered with its own refusal rather than the retry budget the bus wraps it in. A run the start created but could not record is cancelled first, so the next start begins a fresh run instead of joining one nobody vouches for. */
export function startThroughRuns(
  runs: RunsOf<"start" | "cancel">,
): LineStartDeps["start"] {
  return async (lineId, { repo, ...starting }) => {
    const repoRuns = await runs(loreRepoOf(repo ?? null));

    return repoRuns.start(lineId, starting).catch(async (error: unknown) => {
      await cancelUnrecorded(repoRuns, error, repo ?? "");
      throw floorRefusalOf(error);
    });
  };
}

/** The reason a run is cancelled with when its start could not be recorded. */
const START_NOT_RECORDED = "start not recorded";

/** Cancels the run `error` says was created with no recorded start, once and best effort; any other error cancels nothing. Logs name the run, line and repository, never a start item's value or the bearer. */
async function cancelUnrecorded(
  repoRuns: Pick<FloorRuns, "cancel">,
  error: unknown,
  repo: string,
): Promise<void> {
  const unrecorded = unrecordedRunOf(error);

  if (!unrecorded) {
    return;
  }
  const { runId, lineId } = unrecorded;

  console.error(
    `[line-start] the start of run ${runId} on line ${JSON.stringify(lineId)} for ${repo} could not be recorded, so the run is cancelled`,
  );
  await repoRuns.cancel(runId, START_NOT_RECORDED).catch(logUncancelled(runId));
}

function logUncancelled(runId: string): (cancelError: unknown) => void {
  return (cancelError) => {
    console.error(
      `[line-start] run ${runId} could not be cancelled after its start went unrecorded: it is open with no recorded start`,
      cancelError,
    );
  };
}

function floorRefusalOf(error: unknown): unknown {
  return error instanceof Error && isFloorProblem(error.cause)
    ? error.cause
    : error;
}

function poolLineStartDeps(pool: Pool | null) {
  return {
    isOnboarded: (repo: string) => isOnboarded(pool, repo),
    packLines: async () => new Set(await packManagedNames(pool, "pipelines")),
    lineOwners: (repo: string) => lineOwnersOf(pool, repo, floorOwnVersions),
    repoRecord: (repo: string) => repoRecordOf(pool, repo),
    runStart: (runId: string) => runStartOf(pool, runId),
    audit: (entry: LineStartAudit) => auditLineStart(pool, entry),
  };
}

/** What the repository's sync row lists and which other repositories are onboarded, read with the repository's name in any letter case. */
export async function lineOwnersOf(
  pool: Pool | null,
  repo: string,
  ownVersions: OwnVersionsOf,
): Promise<LineOwners> {
  const [listed, otherScopes] = await Promise.all([
    listedLinesOf(pool, repo),
    otherScopesOf(pool, repo),
  ]);

  return {
    listed,
    otherScopes,
    ownVersions: await ownVersionsAmong(ownVersions, repo, listed),
  };
}

async function listedLinesOf(
  pool: Pool | null,
  repo: string,
): Promise<string[]> {
  const synced = await pool?.query<{ lines: string[] }>(
    "SELECT lines FROM lore.repo_pack_syncs WHERE LOWER(repo) = LOWER($1)",
    [repo],
  );
  const row = synced?.rows.at(0);

  return row?.lines ?? [];
}

async function otherScopesOf(
  pool: Pool | null,
  repo: string,
): Promise<string[]> {
  const others = await pool?.query<{ full_name: string }>(
    `SELECT full_name FROM lore.repos WHERE LOWER(full_name) <> LOWER($1) AND ${NOT_A_MIRROR_SQL}`,
    [repo],
  );

  return (others?.rows ?? []).map((row) => repoScopeOf(row.full_name));
}

async function auditLineStart(
  pool: Pool | null,
  { repo, line, issue, starterGithubId, runId, comment }: LineStartAudit,
): Promise<void> {
  await pool?.query(
    "INSERT INTO pipeline.audit_log (event_type, repo, actor, payload) VALUES ('line_start', $1, 'line-start', $2)",
    [
      repo,
      JSON.stringify({
        line,
        issue,
        starter_github_id: starterGithubId,
        run_id: runId,
        ...(comment ? { comment_url: comment } : {}),
      }),
    ],
  );
}
