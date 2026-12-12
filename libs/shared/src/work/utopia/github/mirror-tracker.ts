// Mirrors one issue or pull request into the repo's Utopia knowledge base twice, as its text and as the statements that name it; an entry whose content is what its last push sent keeps that push's date (specs/utopia-graph-mirror FR14.2).

import { createHash } from "node:crypto";
import { trackedStatementItems } from "../../../domain/utopia/github/tracker-statements.js";
import { trackerDocument } from "../../../domain/utopia/github/tracker-text.js";
import type { TrackedEntry } from "../../../domain/github-entries.js";
import type { PushedItemLedger } from "../docs/mirror-document.js";
import {
  combineOutcomes,
  pushDocuments,
  pushItems,
  type DocumentMirrorDeps,
  type MirrorDeps,
  type MirrorOutcome,
} from "../push-items.js";

export interface TrackerMirrorDeps {
  text: DocumentMirrorDeps;
  statements: MirrorDeps;
  /** Where the content hash and the date of each entry's last push are kept; absent, every push takes GitHub's update time. */
  dates?: Pick<PushedItemLedger, "pushedFor" | "record">;
}

export async function mirrorTrackedEntry(
  deps: TrackerMirrorDeps,
  repo: string,
  entry: TrackedEntry,
): Promise<MirrorOutcome> {
  const push = (payload: "text" | "statements", dated: DatedPayload) =>
    datedPush(deps.dates, dateKeyOf(entry, payload), dated);
  const [text, statements] = settledOrThrow(
    await Promise.allSettled([
      push("text", textPayload(deps, repo, entry)),
      push("statements", statementsPayload(deps, repo, entry)),
    ]),
  );

  return combineOutcomes(text, statements);
}

interface DatedPayload {
  content: unknown;
  updatedAt: string;
  push: (date: string) => Promise<MirrorOutcome>;
}

function textPayload(
  deps: TrackerMirrorDeps,
  repo: string,
  entry: TrackedEntry,
): DatedPayload {
  const document = trackerDocument(repo, entry);

  return {
    content: { ...document, doc_time: null },
    updatedAt: entry.updatedAt,
    push: (date) => pushDocuments(deps.text, [{ ...document, doc_time: date }]),
  };
}

function statementsPayload(
  deps: TrackerMirrorDeps,
  repo: string,
  entry: TrackedEntry,
): DatedPayload {
  const statementItems = trackedStatementItems(repo, entry);

  return {
    content: statementItems.map((pushed) => ({ ...pushed, doc_time: null })),
    updatedAt: entry.updatedAt,
    push: (date) =>
      pushItems(
        deps.statements,
        statementItems.map((pushed) => ({ ...pushed, doc_time: date })),
      ),
  };
}

/** One payload pushed under the date of its last push while its content is the same, and that date recorded once it landed; each payload on its own, so a label that changes the text alone does not date the statements anew. */
async function datedPush(
  dates: TrackerMirrorDeps["dates"],
  key: string,
  payload: DatedPayload,
): Promise<MirrorOutcome> {
  const content = createHash("sha256")
    .update(JSON.stringify(payload.content))
    .digest("hex");
  const date = await dateFor(dates, key, content, payload.updatedAt);
  const outcome = await payload.push(date);

  if (dates && outcome.failed.length === 0) {
    await dates.record(key, [content, date]);
  }

  return outcome;
}

/** The ledger key a payload's last push is kept under: a leading `/`, which no repository path starts with. */
function dateKeyOf(
  entry: TrackedEntry,
  payload: "text" | "statements",
): string {
  return `/tracker-date:${payload}:${entry.kind}:${entry.number}`;
}

/** The date of the last push while the content is what it sent, else GitHub's update time. */
async function dateFor(
  dates: TrackerMirrorDeps["dates"],
  key: string,
  content: string,
  updatedAt: string,
): Promise<string> {
  const [lastContent, lastDate] = dates ? await dates.pushedFor(key) : [];

  return lastContent === content && lastDate ? lastDate : updatedAt;
}

/** Both pushes end before a failure is passed on, so the walk's next run of the repo never races a push of this one. */
function settledOrThrow<T>(results: PromiseSettledResult<T>[]): T[] {
  return results.map((result) => {
    if (result.status === "rejected") {
      throw result.reason;
    }

    return result.value;
  });
}
