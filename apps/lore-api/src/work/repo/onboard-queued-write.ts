// What a decided onboarding writes inside its transaction: the repository's row, then its task, with the ticket the repository's state asks for.

import type { PoolClient } from "pg";
import {
  createPipelineTask,
  onboardTicketBody,
  onboardUpdateTicketBody,
  type OnboardState,
  type OnboardTicketOptions,
} from "@re-cinq/lore-shared";
import { markRunningOnFloor } from "./onboard-on-floor.js";
import { upsertRepo, type RepoRow } from "./repo-row-upsert.js";

type RepoIdentity = RepoRow;

export interface QueuedOnboarding {
  /** The spelling the repository's row holds. */
  fullName: string;
  repoId: string;
  taskId: string;
  ticket: string;
  first: boolean;
}

export async function queueLocked(
  client: PoolClient,
  identity: RepoIdentity,
  state: OnboardState,
): Promise<QueuedOnboarding> {
  const { fullName } = identity;
  const ticket = ticketFor(fullName, state, {
    testCommandsDeclared: await testCommandsDeclared(client, fullName),
  });
  const written = await insertRepoAndTask(client, identity, ticket);

  return { ...written, fullName, ticket, first: !state.onboardingPrMerged };
}

/** The ticket the onboard line implements, chosen by the repo's STATE rather than by the `reonboard` flag: the repo page's button always sends that flag, so a first enrolment raised from it must still get the onboarding ticket, and only a repo whose onboarding PR has merged gets the update one. */
function ticketFor(
  fullName: string,
  state: Pick<OnboardState, "onboardingPrMerged">,
  options: OnboardTicketOptions,
): string {
  return state.onboardingPrMerged
    ? onboardUpdateTicketBody(fullName, options)
    : onboardTicketBody(fullName, options);
}

/** Whether `lore.repos.settings.test_commands` already declares the test-command manifest. */
async function testCommandsDeclared(
  client: PoolClient,
  fullName: string,
): Promise<boolean> {
  const { rows } = await client.query<{ settings?: unknown }>(
    "SELECT settings FROM lore.repos WHERE full_name = $1",
    [fullName],
  );
  const settings = rows[0]?.settings as { test_commands?: unknown } | null;

  return (settings?.test_commands ?? null) !== null;
}

/** The repo row FIRST, then its task. The order is load-bearing: the task's trust gate reads that row, so a task created before it would be judged against a repo that does not exist yet. Re-onboarding refreshes the timestamp rather than inserting a second row. */
async function insertRepoAndTask(
  client: PoolClient,
  identity: RepoIdentity,
  ticket: string,
): Promise<{ repoId: string; taskId: string }> {
  const repoId = await upsertRepo(client, identity);
  const task = await createPipelineTask(client, {
    description: ticket,
    taskType: "onboard",
    targetRepo: identity.fullName,
    createdBy: "onboard-system",
    contextBundle: { repo: identity.fullName },
  });

  // Created already running: the floor runs it, and nothing may claim it as pending.
  await markRunningOnFloor(client, task.task_id);

  return { repoId, taskId: task.task_id };
}
