// One handler per subscribed event name, resolved the same way the Floor's registry does, so both drainers agree on retry, dead-lettering, and the visibility budget.

import type { EventHandler } from "@re-cinq/lore-shared/project/events/drain-loop.js";
import { STATIONS } from "../work/registry.js";
import { eventTriggerNames } from "../work/lib/station.js";
import { runSweepFor } from "./runner/run-sweep-for.js";
import {
  floorClient,
  floorConfigured,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import { projectFor, runsOf } from "../outbound/project-boot.js";
import { settings, pipeline } from "../outbound/queues.js";
import {
  loopProgressHandlers,
  loopProgressProductionDeps,
} from "./loop-progress-handlers.js";
import { packConfig } from "@re-cinq/lore-shared/pack-config.js";
import { packPushHandlers, type PackPushDeps } from "./pack-push-handlers.js";
import {
  repoPackCheckHandlers,
  repoPackCheckLine,
} from "./repo-pack-check-handlers.js";
import {
  repoPackSyncHandlers,
  repoPackSyncLine,
} from "./repo-pack-sync-handlers.js";
import { packSyncAnswerLine } from "../work/pack-sync-tick/pack-sync-answer.js";
import { addHandlers } from "./compose-handlers.js";
import { reviewResponseHandlers } from "./review-response-handlers.js";
import { addFloorHandlers } from "./floor-handlers.js";
import { humanInterventionHandlers } from "./human-intervention-handlers.js";
import { specReviewResultHandlers } from "./spec-review-result-handlers.js";
import { workflowUpdateHandlers } from "./workflow-update-handlers.js";
import { renameAgentVariants } from "../outbound/agent-variants.js";
import { repoEventHandlers, type RepoEventDeps } from "./repo-handlers.js";
import {
  loreApiTarget,
  postPackSync,
  postRepoPackCheck,
  postRepoPackSync,
  postUtopiaCommits,
  postUtopiaReleases,
  postUtopiaTracker,
} from "../outbound/lore-api-client.js";
import {
  commitsAnswerLine,
  releasesAnswerLine,
  trackerAnswerLine,
} from "../work/utopia-backfill-tick/commits-answer.js";
import { NO_LORE_API } from "../work/utopia-backfill-tick/run.js";
import { NO_LORE_API as NO_PACK_LORE_API } from "../work/pack-sync-tick/run.js";
import { eventStart } from "@re-cinq/lore-shared/floor/floor-items.js";
import { triageStart } from "../work/issue-triage-tick/issue-triage-tick.js";
import { issueTriageEnabled } from "@re-cinq/lore-shared/loops/loop-enabled.js";
import { reportToVisit } from "@re-cinq/lore-shared/floor/floor-report.js";
import type { MirrorOwnerOf } from "./mirror-drop.js";
import { withProductionMirrorDrop } from "./mirror-push-sync.js";
import { relocateOnTeamChange } from "./team-changed.js";
import { openPrOnBranch } from "@re-cinq/lore-shared/backlog/ticket-holder.js";
import { chunkSchemaOrOrgShared } from "@re-cinq/lore-shared/project/chunks/chunk-schema.js";
import { PgChunks } from "@re-cinq/lore-shared/project/chunks/chunks-pg.js";
import { getPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import { TRIAGE_HUMAN_GATE } from "@re-cinq/lore-shared/loops/answered-stations.js";

async function findParkedVisitId(
  floor: ReturnType<typeof floorClient>,
  run: { id: string; startItems: Record<string, { ref: string }> },
  issueNumber: number,
): Promise<string | null> {
  const startItems: Partial<Record<string, { ref: string }>> = run.startItems;
  const issueItem = startItems["issue_number"];

  if (issueItem?.ref !== String(issueNumber)) {
    return null;
  }
  const visits = await floor.stationRuns.list({ run: run.id });
  const parked = visits.findLast(
    (v) => v.nodeId === TRIAGE_HUMAN_GATE && v.report === null,
  );

  return parked?.id ?? null;
}

const repoEventDeps: RepoEventDeps = {
  labelDispatch: async (repo) => {
    const project = await projectFor(repo);
    const { issues } = project;

    return {
      rawSettings: (name) => settings().rawSettings(name),
      activeTaskByIssue: (name, issueNumber) =>
        pipeline().taskQueue.activeTaskByIssue(name, issueNumber),
      openPrForBranch: (_name, branch) => openPrOnBranch(project, branch),
      addLabel: (issueNumber, label) => issues.addLabel(issueNumber, label),
      comment: (issueNumber, body) => issues.comment(issueNumber, body),
    };
  },
  issueLabels: async (repo) => {
    const { issues } = await projectFor(repo);

    return {
      addLabel: (issueNumber, label) => issues.addLabel(issueNumber, label),
      removeLabel: (issueNumber, label) =>
        issues.removeLabel(issueNumber, label),
    };
  },
  renameRepo: async (from, to) =>
    `${await settings().renameRepo(from, to)}; ${await renameAgentVariants(from, to)}`,
  // This service holds no GitHub reader for history and no Utopia key: the walk runs in lore-api.
  mirrorCommits: (repo, branch) =>
    runMirror((t) => postUtopiaCommits(t, repo, branch), commitsAnswerLine),
  mirrorTracker: (repo) =>
    runMirror((t) => postUtopiaTracker(t, repo), trackerAnswerLine),
  mirrorReleases: (repo) =>
    runMirror((t) => postUtopiaReleases(t, repo), releasesAnswerLine),
  relocateChunks: (repo) =>
    relocateOnTeamChange(
      {
        team: (name) => settings().team(name),
        chunkSchema: (team) => chunkSchemaOrOrgShared(getPool(), team),
        relocate: (schema, name) =>
          new PgChunks(getPool()).relocateLegacyChunks(schema, name),
      },
      repo,
    ),
  triageEnabled: async (repo) =>
    issueTriageEnabled(await settings().rawSettings(repo)),
  startIssueTriage: async (repo, issueNumber, issueUrl, senderGithubId) => {
    const branch = await (await projectFor(repo)).repo.defaultBranch();
    const started = await (
      await runsOf(repo)
    ).start(
      "issue-triage",
      triageStart(
        repo,
        { number: issueNumber, url: issueUrl },
        branch,
        eventStart(senderGithubId),
      ),
    );

    return started.run.id;
  },
  findParkedTriageVisit: async (repo, issueNumber) => {
    const floor = floorClient();
    const { items: runs } = await (
      await runsOf(repo)
    ).page({
      line: "issue-triage",
      open: true,
    });

    for (const run of runs) {
      const visitId = await findParkedVisitId(floor, run, issueNumber);

      if (visitId !== null) {
        return visitId;
      }
    }

    return null;
  },
  reportTriageGate: (visitId) =>
    reportToVisit(floorClient().events, visitId, { outcome: "success" }),
};

async function runMirror<T>(
  post: (target: NonNullable<ReturnType<typeof loreApiTarget>>) => Promise<T>,
  format: (result: T) => string,
): Promise<string> {
  const target = loreApiTarget();

  return target ? format(await post(target)) : NO_LORE_API;
}

export function buildStationHandlers(
  mirrorOwnerOf: MirrorOwnerOf = (repo) => settings().mirrorOwner(repo),
): Map<string, EventHandler> {
  const handlers = new Map<string, EventHandler>();

  // Composed like every other registration: two sweeps may answer one event, each its own half.
  for (const { mod, eventName } of Object.values(STATIONS).flatMap((mod) =>
    eventTriggerNames(mod.manifest).map((eventName) => ({ mod, eventName })),
  )) {
    addHandlers(handlers, new Map([[eventName, runSweepFor(mod, eventName)]]));
  }

  addRepoHandlers(handlers);
  addPackHandlers(handlers);

  if (floorConfigured()) {
    addFloorHandlers(handlers);
  }

  addHandlers(handlers, loopProgressHandlers(loopProgressProductionDeps));
  addHandlers(handlers, specReviewResultHandlers());
  addHandlers(handlers, reviewResponseHandlers());
  addHandlers(handlers, humanInterventionHandlers());

  return withProductionMirrorDrop(handlers, mirrorOwnerOf);
}

/** What a repository's own events ask for, and a person's request for its Lore workflow pull request (#4340). */
function addRepoHandlers(handlers: Map<string, EventHandler>): void {
  addHandlers(handlers, repoEventHandlers(repoEventDeps));
  addHandlers(handlers, workflowUpdateHandlers());
}

/** The organisation pack's push, the check of a repository's own pack on a pull request, and the sync of it on a push to the repository's default branch. */
export function addPackHandlers(handlers: Map<string, EventHandler>): void {
  addHandlers(handlers, packPushHandlers(packPushDeps()));
  addHandlers(handlers, repoPackCheckHandlers({ check: checkRepoPack }));
  addHandlers(
    handlers,
    repoPackSyncHandlers({
      defaultBranch: onboardedDefaultBranch,
      sync: syncRepoPack,
    }),
  );
}

/** A repository Lore has not onboarded answers null without asking GitHub, which would refuse it. */
async function onboardedDefaultBranch(repo: string): Promise<string | null> {
  return (await settings().isOnboarded(repo))
    ? (await projectFor(repo)).repo.defaultBranch()
    : null;
}

async function syncRepoPack(repo: string) {
  const target = loreApiTarget();

  return target
    ? repoPackSyncLine(await postRepoPackSync(target, repo))
    : "no LORE_API_URL configured: the pack sync runs in lore-api";
}

async function checkRepoPack(repo: string, pullNumber: number) {
  const target = loreApiTarget();

  return target
    ? repoPackCheckLine(await postRepoPackCheck(target, repo, pullNumber))
    : "no LORE_API_URL configured: the pack check runs in lore-api";
}

/** The pack repo this service watches; the sync itself is lore-api's, under its lease. */
function packPushDeps(env: NodeJS.ProcessEnv = process.env): PackPushDeps {
  return {
    config: packConfig(env),
    sync: async () => {
      const target = loreApiTarget();

      return target
        ? packSyncAnswerLine(await postPackSync(target))
        : NO_PACK_LORE_API;
    },
  };
}
