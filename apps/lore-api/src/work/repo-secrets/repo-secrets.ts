// A repository's agent secrets, as a person sets them on its Settings page: the keys of the Kubernetes Secret the floor keeps for the repository, which an agent file names under `config.secrets`. Lore holds none of it: the floor seals each value for the cluster that will hold it, and answers key names and never a value.
import type { AuditPort } from "@re-cinq/lore-shared/project/audit/audit-port.js";
import { floorRepoOf } from "@re-cinq/lore-shared/floor/floor-items.js";

/** One cluster's part of the floor's answer that this reads. */
export interface FloorSecretCluster {
  clusterId: string;
  /** A set can be sent there now. */
  ready: boolean;
  keys: string[];
  pending: { key: string; action: "set" | "delete" }[];
  failed: { key: string; action: "set" | "delete"; error: string }[];
}

export interface FloorSecretView {
  repo: string;
  secret: string;
  clusters: FloorSecretCluster[];
}

export interface FloorSecretQueued {
  secret: string;
  skipped: string[];
}

/** The floor's three repository-secret calls, each taking the repository as the floor names it. */
export interface RepoSecretsFloor {
  view(floorRepo: string): Promise<FloorSecretView>;
  setKey(
    floorRepo: string,
    key: string,
    value: string,
  ): Promise<FloorSecretQueued>;
  deleteKey(floorRepo: string, key: string): Promise<FloorSecretQueued>;
}

export interface RepoSecretsDeps {
  floor: RepoSecretsFloor;
  audit: Pick<AuditPort, "write">;
}

export type RepoSecretState = "set" | "setting" | "removing" | "failed";

export interface RepoSecretKey {
  key: string;
  state: RepoSecretState;
  /** Why a cluster could not take the change, led by the cluster's name; null unless `failed`. */
  error: string | null;
}

export interface RepoSecrets {
  /** The Kubernetes Secret the agents of this repository read. */
  secret_name: string;
  /** Whether a secret can be set now: a cluster is ready to take one. */
  available: boolean;
  keys: RepoSecretKey[];
}

/** The person behind a change; null for a token caller, which has none. */
export type RepoSecretAsker = { login: string } | null;

export const REPO_SECRET_SET_AUDIT = "repo_secret_set";
export const REPO_SECRET_DELETED_AUDIT = "repo_secret_deleted";

/** The repository's secrets by key, sorted, each with the state its clusters agree on. */
export async function listRepoSecrets(
  { floor }: Pick<RepoSecretsDeps, "floor">,
  repo: string,
): Promise<RepoSecrets> {
  const { secret, clusters } = await floor.view(floorRepoOf(repo));

  return {
    secret_name: secret,
    available: clusters.some((cluster) => cluster.ready),
    keys: keysOf(clusters).map((key) => keyState(key, clusters)),
  };
}

/** Sets one key and records who did; the value goes to the floor and nowhere else. A set the floor refuses is not recorded, and a record that cannot be written is logged and does not fail the set. */
export async function setRepoSecret(
  deps: RepoSecretsDeps,
  repo: string,
  asker: RepoSecretAsker,
  { key, value }: { key: string; value: string },
): Promise<{ skipped_clusters: string[] }> {
  const queued = await deps.floor.setKey(floorRepoOf(repo), key, value);

  await record(deps, REPO_SECRET_SET_AUDIT, {
    repo,
    asker,
    key,
    secretName: queued.secret,
  });

  return { skipped_clusters: queued.skipped };
}

/** Removes one key and records who did. */
export async function deleteRepoSecret(
  deps: RepoSecretsDeps,
  repo: string,
  asker: RepoSecretAsker,
  key: string,
): Promise<{ skipped_clusters: string[] }> {
  const queued = await deps.floor.deleteKey(floorRepoOf(repo), key);

  await record(deps, REPO_SECRET_DELETED_AUDIT, {
    repo,
    asker,
    key,
    secretName: queued.secret,
  });

  return { skipped_clusters: queued.skipped };
}

interface RecordedChange {
  repo: string;
  asker: RepoSecretAsker;
  key: string;
  secretName: string;
}

// The floor has taken the change by now, so a record that cannot be written must not turn the answer into an error: the person would save again a change that is already on its way. The failure is logged with the key, never the value.
async function record(
  { audit }: Pick<RepoSecretsDeps, "audit">,
  eventType: string,
  change: RecordedChange,
): Promise<void> {
  await audit.write(auditRow(eventType, change)).catch((error: unknown) => {
    console.error(
      `[repo-secrets] ${eventType} of ${change.key} for ${change.repo} could not be recorded`,
      error,
    );
  });
}

function auditRow(eventType: string, change: RecordedChange) {
  return {
    event_type: eventType,
    repo: change.repo,
    actor: change.asker?.login ?? null,
    payload: { key: change.key, secret_name: change.secretName },
  };
}

function keysOf(clusters: FloorSecretCluster[]): string[] {
  const named = clusters.flatMap((cluster) => [
    ...cluster.keys,
    ...cluster.pending.map((change) => change.key),
    ...cluster.failed.map((change) => change.key),
  ]);

  return [...new Set(named)].sort((left, right) => left.localeCompare(right));
}

// A change on its way is the newest word on a key, so it wins; then a failure, which a person must act on; a key every cluster simply holds is set.
function keyState(key: string, clusters: FloorSecretCluster[]): RepoSecretKey {
  const pending = clusters
    .flatMap((cluster) => cluster.pending)
    .find((change) => change.key === key);

  if (pending) {
    return { key, state: stateOfPending(pending.action), error: null };
  }
  const error = failureOf(key, clusters);

  return { key, state: error === null ? "set" : "failed", error };
}

// The first cluster's reason, led by the cluster's name; null when every cluster took the key.
function failureOf(key: string, clusters: FloorSecretCluster[]): string | null {
  const reasons = clusters.flatMap(({ clusterId, failed }) =>
    failed
      .filter((change) => change.key === key)
      .map((change) => `${clusterId}: ${change.error}`),
  );

  return reasons[0] ?? null;
}

function stateOfPending(action: "set" | "delete"): RepoSecretState {
  return action === "set" ? "setting" : "removing";
}
