// Wires the event handlers that drive runs on the external Floor when FLOOR_API_URL is configured.

import type { EventHandler } from "@re-cinq/lore-shared/project/events/drain-loop.js";
import { floorClient } from "@re-cinq/lore-shared/floor/floor-client.js";
import { projectFor, runsOf } from "../outbound/project-boot.js";
import { eventProxy, pipeline, taskStore } from "../outbound/queues.js";
import { tickDeps } from "../work/loop-tick/run.js";
import {
  judgeFloorPullRequest,
  productionPrReads,
} from "../work/pr-ready-check/pr-ready-check.js";
import { addHandlers } from "./compose-handlers.js";
import {
  floorReviewHandlers,
  floorReviewProductionDeps,
} from "./floor-review-handlers.js";
import {
  floorPlanHandlers,
  type FloorPlanDeps,
} from "./floor-plan-handlers.js";
import {
  loopMergeHandlers,
  withProjectIssues,
  type LoopMergeDeps,
} from "./loop-merge-handlers.js";
import {
  loopUpkeepHandlers,
  type LoopUpkeepDeps,
} from "./loop-upkeep-handlers.js";
import { installationActive } from "./installation-paused.js";
import { loopTicketStartHandlers } from "./loop-ticket-start-handlers.js";
import {
  floorSpecTicketsHandlers,
  floorSpecTicketsProductionDeps,
} from "./floor-spec-tickets-handlers.js";

const floorPlanDeps: FloorPlanDeps = {
  floor: () => ({ ...floorClient(), runsOf }),
};

const loopMergeDeps: LoopMergeDeps = withProjectIssues(
  {
    tasks: {
      latestLoopTaskByIssue: (repo, issueNumber) =>
        pipeline().taskQueue.latestLoopTaskByIssue(repo, issueNumber),
      setStatusIf: (id, expected, status, extra) =>
        taskStore().setStatusIf(id, expected, status, extra),
      recordEvent: (id, from, to, meta) =>
        taskStore().recordEvent(id, from, to, meta),
    },
    emitTick: emitLoopTick,
  },
  projectFor,
);

const loopUpkeepDeps: LoopUpkeepDeps = {
  floor: () => ({ blobs: floorClient().blobs, runsOf }),
  project: async (repo) => {
    const project = await projectFor(repo);

    return {
      pulls: project.pulls,
      repo: project.repo,
      issues: project.issues,
      settings: project.settings,
    };
  },
  latestLoopTaskByIssue: (repo, issueNumber) =>
    pipeline().taskQueue.latestLoopTaskByIssue(repo, issueNumber),
  judgeParked: judgeFloorPullRequest,
  peopleThreads: async (repo, prNumber) => {
    const reads = productionPrReads(projectFor);
    const [threads, reviews] = await Promise.all([
      reads.prPeopleThreads!(repo, prNumber),
      reads.prPeopleReviews!(repo, prNumber),
    ]);

    return threads.length + reviews.length;
  },
};

export function addFloorHandlers(handlers: Map<string, EventHandler>): void {
  addHandlers(handlers, floorReviewHandlers(floorReviewProductionDeps));
  addHandlers(handlers, floorPlanHandlers(floorPlanDeps));
  addHandlers(handlers, loopMergeHandlers(loopMergeDeps));
  addHandlers(handlers, loopUpkeepHandlers(loopUpkeepDeps));
  addHandlers(
    handlers,
    loopTicketStartHandlers({
      tick: tickDeps(),
      installationActive,
    }),
  );
  addHandlers(
    handlers,
    floorSpecTicketsHandlers(floorSpecTicketsProductionDeps),
  );
}

/** Queued rather than inserted, so a router blip costs a late tick and not a lost one: the next ticket starts in seconds, not at the next safety tick. Mirrors `loop-closed-deps.ts`'s own `queueLoopTick`. */
function emitLoopTick(repo: string): Promise<void> {
  return eventProxy().emit({
    kind: "event",
    event: {
      eventName: "cron.implementation_loop.tick",
      source: "internal",
      params: { repo },
    },
  });
}
