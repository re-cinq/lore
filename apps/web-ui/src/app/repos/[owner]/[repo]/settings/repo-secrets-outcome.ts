// What the Secrets card is told after it reads or changes a repository's agent secrets (specs/repository-secrets). Kept apart from the server actions so the card and its tests need no server module.
import type { components } from "@/lib/api/schema";
import type { ApiResult } from "@/lib/api/result";

export type RepoSecrets = components["schemas"]["RepoSecrets"];

type Changed = { skipped_clusters: string[] };

export type SecretsOutcome =
  | { ok: true; secrets: RepoSecrets; skipped: string[] }
  | { ok: false; said: string };

/** What a secret's key may hold: what a Kubernetes Secret takes. */
export const SECRET_KEY_PATTERN = /^[-._a-zA-Z0-9]{1,253}$/;

const SAID_FOR_CODE: Record<number, string> = {
  403: "Only a maintainer or an admin of this repository can see and set its secrets.",
  503: "Secrets cannot be set from Lore on this install: its floor does not offer it.",
};

/** The secrets as they read after a change (`change` null for a plain read), or the sentence that says why the first refused call was refused. */
export function secretsOutcome(
  change: ApiResult<Changed> | null,
  listed: ApiResult<RepoSecrets>,
): SecretsOutcome {
  if (change !== null && change.status !== "ok") {
    return { ok: false, said: saidOf(change) };
  }

  if (listed.status !== "ok") {
    return { ok: false, said: saidOf(listed) };
  }

  return {
    ok: true,
    secrets: listed.data,
    skipped: change?.data.skipped_clusters ?? [],
  };
}

/** Whether a change is still on its way to a cluster, so the card should read again. */
export function settling(secrets: RepoSecrets): boolean {
  return secrets.keys.some(
    ({ state }) => state === "setting" || state === "removing",
  );
}

function saidOf(
  refused: Exclude<ApiResult<unknown>, { status: "ok" }>,
): string {
  if (refused.status === "unconfigured") {
    return "The Lore API is not configured.";
  }

  return SAID_FOR_CODE[refused.code ?? 0] ?? refused.message;
}
