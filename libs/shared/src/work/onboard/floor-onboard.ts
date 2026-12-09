// Starting a repository's onboarding on the external floor: the run is keyed on its task, works on the task's branch, and reads the onboarding ticket as a file.
import type { FloorClient } from "@re-cinq/floor-client";
import {
  fileItem,
  gitItem,
  valueItem,
} from "../../outbound/floor/floor-items.js";
import type { RunsOf } from "../../outbound/project/runs/runs.js";

export const ONBOARD_LINE = "onboard";

const TASK_ID_PREFIX = 8;

export interface OnboardFloor {
  runsOf: RunsOf;
  blobs: Pick<FloorClient["blobs"], "put">;
}

export interface OnboardStart {
  repo: string;
  /** The onboarding branch, which must already exist: the floor clones it when the first visit opens. */
  branch: string;
  taskId: string;
  ticket: string;
  /** The signed-in person's GitHub token, which `enrol` commits with (FR-296); left out, the App commits. */
  credential?: string;
  /** How the onboarding began: `person:<GitHub id>` or `schedule` (FR-215). */
  startedBy: string;
  /** Whether the request, under its lock, decided this is a first onboarding: the run acts on that decision and never reads it again from the row, which can change meanwhile (#4341). */
  first?: boolean;
}

export function onboardBranchOf(taskId: string): string {
  return `lore/onboard/${taskId.substring(0, TASK_ID_PREFIX)}`;
}

/** The id of the run started, or of the open one this start joined. */
export async function startOnboardRun(
  floor: OnboardFloor,
  start: OnboardStart,
): Promise<string> {
  const runs = await floor.runsOf(start.repo);
  const started = await runs.start(ONBOARD_LINE, {
    startItems: await startItemsOf(floor, start),
  });

  return started.run.id;
}

async function startItemsOf(
  floor: OnboardFloor,
  { repo, branch, taskId, ticket, credential, startedBy, first }: OnboardStart,
) {
  const stored = await floor.blobs.put(
    new TextEncoder().encode(ticket),
    "text/markdown",
  );

  return {
    repo: gitItem(repo, branch),
    task_id: valueItem(taskId),
    ticket: fileItem(stored.hash),
    started_by: valueItem(startedBy),
    ...decisionItem(first),
    ...(credential
      ? { credential: await credentialItem(floor, credential) }
      : {}),
  };
}

/** The request's decision as the item `first_onboarding`; none when the caller made no decision. */
function decisionItem(
  first: OnboardStart["first"],
): Record<string, ReturnType<typeof valueItem>> {
  if (first === undefined) {
    return {};
  }

  return { first_onboarding: valueItem(first ? "true" : "false") };
}

async function credentialItem(floor: OnboardFloor, credential: string) {
  const stored = await floor.blobs.put(
    new TextEncoder().encode(credential),
    "text/plain",
  );

  return fileItem(stored.hash);
}
