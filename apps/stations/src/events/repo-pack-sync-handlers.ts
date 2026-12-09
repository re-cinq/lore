// A push to a repository's default branch asks lore-api to apply its `.lore/` folder. A push event carries no changed paths, so every default-branch push asks, and lore-api answers `unchanged` or writes nothing when the folder did not change. This service only asks.
import {
  RepoPackSyncResultSchema,
  type RepoPackSyncResult,
} from "@re-cinq/lore-shared/models/pack-sync-state.js";
import type { EventHandler } from "@re-cinq/lore-shared/project/events/drain-loop.js";
import type { LoreApiAnswer } from "../outbound/lore-api-client.js";
import { repoPackAnswerLine } from "../outbound/repo-pack-answer.js";

export const REPO_PACK_SYNC_EVENTS: readonly string[] = ["github.push"];

export interface RepoPackSyncDeps {
  /** The repository's default branch, or null for a repository Lore has not onboarded. */
  defaultBranch(repo: string): Promise<string | null>;
  /** Posts to lore-api's `POST /api/repos/{owner}/{repo}/pack/sync` and answers what it said, in one line. */
  sync(repo: string): Promise<string>;
}

export function repoPackSyncHandlers(
  deps: RepoPackSyncDeps,
): Map<string, EventHandler> {
  return new Map(REPO_PACK_SYNC_EVENTS.map((event) => [event, onPush(deps)]));
}

function onPush(deps: RepoPackSyncDeps): EventHandler {
  return async (params) => {
    const { repo, branch } = params as { repo?: string; branch?: string };

    if (!repo || !branch || branch !== (await deps.defaultBranch(repo))) {
      return;
    }

    console.log(`[stations] pack sync of ${repo}: ${await deps.sync(repo)}`);
  };
}

/** What the handler logs of lore-api's answer. A 5xx or a 429 throws, so the delivery is tried again; another refusal is only logged. */
export function repoPackSyncLine(answer: LoreApiAnswer): string {
  return repoPackAnswerLine(answer, RepoPackSyncResultSchema, syncResultLine);
}

function syncResultLine(result: RepoPackSyncResult): string {
  if ("skipped" in result) {
    return result.skipped;
  }

  if ("error" in result) {
    return `failed: ${result.error}`;
  }

  return "changed" in result
    ? `applied ${result.commit}: ${String(result.changed.length)} changed, ${String(result.refused.length)} refused`
    : `unchanged at ${result.commit}`;
}
