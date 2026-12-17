"use server";

import { revalidatePath } from "next/cache";
import { markRepoOnboarded, moveMirror } from "@/lib/api/repos";
import {
  deleteRepoSecret,
  listRepoSecrets,
  setRepoSecret,
} from "@/lib/api/repo-secrets";
import { secretsOutcome, type SecretsOutcome } from "./repo-secrets-outcome";
import {
  mirrorMoveOutcome,
  type MirrorMoveOutcome,
  type MirrorMoveRequest,
} from "./mirror-move-outcome";

/** Previews or does the mirror's move for the repository (specs/public-mirror) and answers the counts or the sentence the card shows; the settings page is not revalidated, since the move leaves the saved mirror's field as it was. */
export async function moveMirrorAction(
  repo: string,
  request: MirrorMoveRequest,
): Promise<MirrorMoveOutcome> {
  return mirrorMoveOutcome(await moveMirror(repo, request));
}

/** Marks the repository onboarded and answers null, or the sentence that says why the route refused. */
export async function markOnboardedAction(
  repo: string,
): Promise<string | null> {
  const result = await markRepoOnboarded(repo);

  if (result.status === "ok") {
    revalidatePath(`/repos/${repo}`, "layout");

    return null;
  }

  return `Could not mark the repository onboarded: ${result.status === "error" ? result.message : "Lore API unconfigured"}.`;
}

/** The repository's agent secrets by key, or the sentence that says why they cannot be read (specs/repository-secrets). */
export async function readSecretsAction(repo: string): Promise<SecretsOutcome> {
  return secretsOutcome(null, await listRepoSecrets(repo));
}

/** Sets one key and answers the secrets as they read after it. The value goes to lore-api and is kept nowhere here. */
export async function saveSecretAction(
  repo: string,
  key: string,
  value: string,
): Promise<SecretsOutcome> {
  const changed = await setRepoSecret(repo, key, value);

  return secretsOutcome(changed, await listRepoSecrets(repo));
}

/** Removes one key and answers the secrets as they read after it. */
export async function removeSecretAction(
  repo: string,
  key: string,
): Promise<SecretsOutcome> {
  const changed = await deleteRepoSecret(repo, key);

  return secretsOutcome(changed, await listRepoSecrets(repo));
}
