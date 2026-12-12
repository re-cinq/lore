import type { Octokit } from "octokit";
import type { CheckRunInput } from "./github-port.js";
import { split } from "./platform-github-support.js";
import type { ChecksApi } from "./platform-github-api.js";

/** Repo-level config writes (Actions variables/secrets, check runs) — consumed by the settings adapter. */

export async function upsertCheckRun(
  ok: Octokit,
  repo: string,
  input: CheckRunInput,
): Promise<void> {
  const [owner, name] = split(repo);
  const { checks } = ok.rest;
  const existing = await findCheckRun(checks, { owner, name }, input);

  if (existing) {
    await updateCheckRun(checks, { owner, name }, Number(existing.id), input);

    return;
  }
  await createCheckRun(checks, { owner, name }, input);
}

/** The check run this commit already carries under this name, if any. Keyed on head sha AND name so a re-run updates its own row instead of stacking a second check beside it. */
async function findCheckRun(
  checks: ChecksApi,
  { owner, name }: { owner: string; name: string },
  input: CheckRunInput,
) {
  const { data: page } = await checks.listForRef({
    owner,
    repo: name,
    ref: input.headSha,
    check_name: input.name,
  });

  return page.check_runs.at(0);
}

/** Rewrites the check run this commit already carries, leaving its identity (sha + name) alone. */
async function updateCheckRun(
  checks: ChecksApi,
  { owner, name }: { owner: string; name: string },
  checkRunId: number,
  input: CheckRunInput,
): Promise<void> {
  await checks.update({
    owner,
    repo: name,
    check_run_id: checkRunId,
    ...checkRunFields(input),
  });
}

/** Files the first check run for this sha under this name. */
async function createCheckRun(
  checks: ChecksApi,
  { owner, name }: { owner: string; name: string },
  input: CheckRunInput,
): Promise<void> {
  await checks.create({
    owner,
    repo: name,
    name: input.name,
    head_sha: input.headSha,
    ...checkRunFields(input),
  });
}

/** The mutable half of a check run — the same payload whether it is being created or updated. Conclusion and details URL are omitted while absent: a check still in progress has no conclusion, and sending an empty one would fail the call. */
function checkRunFields(input: CheckRunInput) {
  return {
    status: input.status,
    ...(input.conclusion ? { conclusion: input.conclusion } : {}),
    ...(input.detailsUrl ? { details_url: input.detailsUrl } : {}),
    output: { title: input.title, summary: input.summary },
  };
}

export async function setRepoVariable(
  ok: Octokit,
  repo: string,
  name: string,
  value: string,
): Promise<void> {
  const [owner, repoName] = split(repo);
  const variable = { owner, repo: repoName, name, value };
  const { actions } = ok.rest;

  try {
    await actions.updateRepoVariable(variable);
  } catch {
    await actions.createRepoVariable(variable);
  }
}

export type WorkflowState = "active" | "disabled" | "missing";

export async function workflowState(
  ok: Octokit,
  repo: string,
  file: string,
): Promise<WorkflowState> {
  const [owner, repoName] = split(repo);

  const { actions } = ok.rest;
  const found = actions.getWorkflow({
    owner,
    repo: repoName,
    workflow_id: file,
  });

  return found.then(stateOf, missingOn404);
}

function stateOf({
  data: workflow,
}: {
  data: { state: string };
}): WorkflowState {
  return workflow.state === "active" ? "active" : "disabled";
}

function missingOn404(error: unknown): WorkflowState {
  if ((error as { status?: number }).status === 404) {
    return "missing";
  }
  throw error;
}

export async function enableWorkflow(
  ok: Octokit,
  repo: string,
  file: string,
): Promise<void> {
  const [owner, repoName] = split(repo);

  const { actions } = ok.rest;

  await actions.enableWorkflow({
    owner,
    repo: repoName,
    workflow_id: file,
  });
}

/** GitHub answers 422 for a workflow with no `workflow_dispatch` trigger; the error propagates with GitHub's message. */
export async function dispatchWorkflow(
  ok: Octokit,
  repo: string,
  file: string,
  ref: string,
): Promise<void> {
  const [owner, repoName] = split(repo);

  const { actions } = ok.rest;

  await actions.createWorkflowDispatch({
    owner,
    repo: repoName,
    workflow_id: file,
    ref,
  });
}

interface Sodium {
  ready: Promise<void>;
  base64_variants: { ORIGINAL: number };
  from_base64(input: string, variant: number): Uint8Array;
  from_string(input: string): Uint8Array;
  crypto_box_seal(message: Uint8Array, publicKey: Uint8Array): Uint8Array;
  to_base64(input: Uint8Array, variant: number): string;
}

export async function setRepoSecret(
  ok: Octokit,
  repo: string,
  name: string,
  value: string,
): Promise<void> {
  const [owner, repoName] = split(repo);
  const { actions } = ok.rest;
  const { data: pubKey } = await actions.getRepoPublicKey({
    owner,
    repo: repoName,
  });

  await actions.createOrUpdateRepoSecret({
    owner,
    repo: repoName,
    secret_name: name,
    encrypted_value: await sealForRepo(value, pubKey.key),
    key_id: pubKey.key_id,
  });
}

/** Deletes a repository's Actions secret; a secret GitHub does not hold (404) is already deleted. */
export async function deleteRepoSecret(
  ok: Octokit,
  repo: string,
  name: string,
): Promise<void> {
  const [owner, repoName] = split(repo);
  const { actions } = ok.rest;

  await actions
    .deleteRepoSecret({ owner, repo: repoName, secret_name: name })
    .catch(goneOn404);
}

function goneOn404(error: unknown): void {
  if ((error as { status?: number }).status !== 404) {
    throw error;
  }
}

/** The value sealed to the repo's Actions public key. GitHub never accepts a plaintext secret — the box is built client-side, so the value in flight is already unreadable to anything but that repo. */
async function sealForRepo(value: string, publicKey: string): Promise<string> {
  // Indirected through a variable so tsc doesn't demand a declaration file; runtime-deps.test.ts pins it as a production dep of libs/shared instead.
  const spec = "libsodium-wrappers";
  const sodium = ((await import(spec)) as { default: Sodium }).default;

  await sodium.ready;
  const sealed = sodium.crypto_box_seal(
    sodium.from_string(value),
    sodium.from_base64(publicKey, sodium.base64_variants.ORIGINAL),
  );

  return sodium.to_base64(sealed, sodium.base64_variants.ORIGINAL);
}
