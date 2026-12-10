// The weekly Utopia backfill (specs/utopia-graph-mirror FR7.7) visits one repository at a time, including those with a base set up before onboarding completes.

import type { UtopiaBackfillRepo } from "@re-cinq/lore-shared/project/settings/settings-port.js";
import {
  UtopiaBackfillSummarySchema,
  type UtopiaBackfillSummary,
} from "@re-cinq/lore-shared/utopia/backfill-summary.js";

import {
  askFor,
  counted,
  refusedLine,
  type RepoAnswer,
} from "../lib/repo-sweep.js";

/** What lore-api answered one backfill with, read whole. */
export type BackfillAnswer = RepoAnswer;

export interface UtopiaBackfillTickDeps {
  repos: () => Promise<UtopiaBackfillRepo[]>;
  backfill: (repo: string) => Promise<BackfillAnswer>;
  log: (line: string) => void;
}

export const NO_UTOPIA =
  "no Utopia on this deployment: lore-api answered the backfill 503";

const EIGHT_DAYS_MS = 8 * 24 * 60 * 60 * 1000;

type RepoOutcome = "done" | "skipped" | "failed";

type Judge = (
  repo: string,
  answer: BackfillAnswer,
  log: UtopiaBackfillTickDeps["log"],
) => RepoOutcome | "unavailable";

export async function utopiaBackfillTick(
  deps: UtopiaBackfillTickDeps,
  now = new Date(),
): Promise<string> {
  const tally: Record<RepoOutcome, string[]> = {
    done: [],
    skipped: [],
    failed: [],
  };

  for (const candidate of await deps.repos()) {
    const outcome = await backfillRepository(candidate, deps, now);

    if (outcome === "unavailable") {
      return NO_UTOPIA;
    }
    tally[outcome].push(candidate.repo);
  }

  return `utopia backfill: ${counted(tally, "done")}, ${counted(tally, "skipped")}, ${counted(tally, "failed")}`;
}

async function backfillRepository(
  { repo, eligible, lastCompletedAt }: UtopiaBackfillRepo,
  deps: UtopiaBackfillTickDeps,
  now: Date,
): Promise<RepoOutcome | "unavailable"> {
  if (!eligible) {
    deps.log(
      `${repo}: skipped, onboarding is incomplete and no Utopia base is configured`,
    );

    return "skipped";
  }
  const answer = await askFor(deps.backfill, repo);
  const outcome = judgeAnswer(repo, answer, deps.log);

  if (outcome === "failed" || outcome === "skipped") {
    reportBackfillAge(repo, lastCompletedAt, now, deps.log);
  }

  return outcome;
}

function reportBackfillAge(
  repo: string,
  lastCompletedAt: Date | null,
  now: Date,
  log: UtopiaBackfillTickDeps["log"],
): void {
  if (!lastCompletedAt) {
    log(`${repo}: no completed backfill recorded`);

    return;
  }

  if (now.getTime() - lastCompletedAt.getTime() > EIGHT_DAYS_MS) {
    log(
      `${repo}: last completed backfill was more than eight days ago (${lastCompletedAt.toISOString()})`,
    );
  }
}

const mirrored: Judge = (repo, answer, log) => {
  const summary = summaryOf(answer.body);

  if (!summary) {
    log(
      `${repo}: 200 with an unreadable summary: ${answer.body.slice(0, 300)}`,
    );

    return "failed";
  }
  log(
    `${repo}: ${summary.documents} documents at ${summary.commit.slice(0, 7)}: ${summary.created} created, ${summary.updated} updated, ${summary.unchanged} unchanged, ${summary.failed.length} failed`,
  );
  summary.failed.forEach((failure) => log(`${repo}:   failed: ${failure}`));

  return summary.failed.length === 0 ? "done" : "failed";
};

/** A 200 from a proxy in front of lore-api can carry an HTML page: that repo failed, the sweep goes on. */
function summaryOf(body: string): UtopiaBackfillSummary | null {
  try {
    return UtopiaBackfillSummarySchema.parse(JSON.parse(body));
  } catch {
    return null;
  }
}

const skipped: Judge = (repo, answer, log) => {
  log(`${repo}: skipped, ${answer.body}`);

  return "skipped";
};

const refused: Judge = (repo, answer, log) => {
  log(refusedLine(repo, answer));

  return "failed";
};

const JUDGES: Readonly<Partial<Record<number, Judge>>> = {
  200: mirrored,
  409: skipped,
  503: () => "unavailable",
};

function judgeAnswer(
  repo: string,
  answer: BackfillAnswer,
  log: UtopiaBackfillTickDeps["log"],
): RepoOutcome | "unavailable" {
  const judge = JUDGES[answer.status] ?? refused;

  return judge(repo, answer, log);
}
