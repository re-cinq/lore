/** Points the repo's workflows back at Lore, before the onboarding PR opens. */

import { githubCanReach } from "../../domain/github-reachable-url.js";
import { errorMessage } from "../../lib/error-classify.js";

/** Mints the repository's own CI key (FR-078), the value of its LORE_INGEST_TOKEN secret in place of the shared admin token (FR-277, FR-278, FR-492). */
export type CiKeySource = () => Promise<CiKey>;

/** The key lore-api minted and the CI auth mode of the install, which onboarding writes as the LORE_CI_AUTH variable (FR-448). */
export interface CiKey {
  token: string;
  ciAuth: string;
  /** True once the repository's workflow is in the moved form (FR-513). */
  workflowMoved?: boolean;
}

/** The slice of `project.settings` the callback writes through. */
export interface IngestCallbackSettings {
  setRepoVariable(name: string, value: string): Promise<void>;
  setRepoSecret(name: string, value: string): Promise<void>;
}

/** Point the repo's workflows back at Lore, BEFORE the PR opens so a failure here is still reportable in the PR body. An unset value is never written as an empty variable — that would leave lore-ingest.yml failing on a blank URL while looking configured. */
export async function configureIngestCallback(
  settings: IngestCallbackSettings,
  ciKey: CiKeySource,
): Promise<string[]> {
  const failures: string[] = [];

  await setIngestVariable(settings, failures);
  await setIngestSecret(settings, ciKey, failures);

  return failures;
}

async function setIngestVariable(
  settings: IngestCallbackSettings,
  failures: string[],
): Promise<void> {
  const url = process.env.LORE_INGEST_URL || "";
  const gap = ingestUrlGap(url);

  if (gap) {
    failures.push(gap);

    return;
  }

  await settings
    .setRepoVariable("LORE_INGEST_URL", url)
    .catch((err: unknown) =>
      failures.push(
        `the \`LORE_INGEST_URL\` repo variable could not be set: ${errorMessage(err)}`,
      ),
    );
}

function ingestUrlGap(url: string): string | null {
  if (!url) {
    return "`LORE_INGEST_URL` is not configured on the Lore deployment — set the repo variable manually or fix the deployment, or ingest calls will never reach Lore";
  }

  if (!githubCanReach(url)) {
    return `the deployment's \`LORE_INGEST_URL\` is \`${url}\`, which GitHub's runners cannot reach — set it to the public lore-api URL, or ingest calls will never reach Lore`;
  }

  return null;
}

async function setIngestSecret(
  settings: IngestCallbackSettings,
  ciKey: CiKeySource,
  failures: string[],
): Promise<void> {
  const key = await mintedKey(ciKey, failures);

  if (!key) {
    return;
  }
  await setRepoValue(
    { name: "LORE_CI_AUTH", kind: "variable", value: key.ciAuth },
    (n, v) => settings.setRepoVariable(n, v),
    failures,
  );

  if (key.ciAuth !== "identity") {
    await setIngestTokenSecret(settings, key.token, failures);
  }
}

async function setIngestTokenSecret(
  settings: IngestCallbackSettings,
  token: string,
  failures: string[],
): Promise<void> {
  await setRepoValue(
    { name: "LORE_INGEST_TOKEN", kind: "secret", value: token },
    (n, v) => settings.setRepoSecret(n, v),
    failures,
  );
}

type RepoValue = {
  name: string;
  kind: "variable" | "secret";
  value: string;
};

function setRepoValue(
  { name, kind, value }: RepoValue,
  set: (name: string, value: string) => Promise<void>,
  failures: string[],
): Promise<void> {
  return set(name, value).catch((err: unknown) => {
    failures.push(
      `the \`${name}\` repo ${kind} could not be set: ${errorMessage(err)}`,
    );
  });
}

/** The repository's fresh CI key, or null with the reason recorded as a gap, so the secret it already holds stays. */
function mintedKey(
  ciKey: CiKeySource,
  failures: string[],
): Promise<CiKey | null> {
  return ciKey().catch((err: unknown) => {
    failures.push(
      `the repository's CI key could not be minted, so the \`LORE_INGEST_TOKEN\` repo secret was left as it is: ${errorMessage(err)}`,
    );

    return null;
  });
}

/** What lore-api answers the ingest-secret repair: the install's CI auth mode, and the repository's fresh key on an install in token mode. On an install in identity mode it mints none, so `token` is null. */
export interface RepairKey {
  ciAuth: string;
  token: string | null;
}

/** What the repair did for one repository: what it could not do, the install's CI auth mode when lore-api answered it, and whether it wrote the repository's key. */
export interface RepairOutcome {
  failures: string[];
  ciAuth: string | null;
  keyWritten: boolean;
}

/** The ingest-secret repair's part for one repository (FR-552): the `LORE_INGEST_URL` variable, and on an install in token mode the repository's own key. It never sets `LORE_CI_AUTH`: only the reconciliation job changes how a repository's CI authenticates. Onboarding does not come through here. */
export async function repairIngest(
  settings: IngestCallbackSettings,
  askKey: () => Promise<RepairKey>,
): Promise<RepairOutcome> {
  const failures: string[] = [];

  await setIngestVariable(settings, failures);
  const key = await askedKey(askKey, failures);

  if (!key?.token) {
    return { failures, ciAuth: key?.ciAuth ?? null, keyWritten: false };
  }
  const before = failures.length;

  await setIngestTokenSecret(settings, key.token, failures);
  const keyWritten = failures.length === before;

  if (!keyWritten) {
    failures.push(STALE_SECRET);
  }

  return { failures, ciAuth: key.ciAuth, keyWritten };
}

/** lore-api revoked the repository's earlier key when it minted the new one, so a secret that could not be written holds a key that no longer works. The reader is told, because "could not be set" alone reads as nothing changed. */
const STALE_SECRET =
  "the repository's earlier CI key is already revoked and the new key was not stored, so its `LORE_INGEST_TOKEN` repo secret is stale until the repair runs again";

/** lore-api's answer, or null with the reason recorded as a gap, so the secret the repository already holds stays. */
function askedKey(
  askKey: () => Promise<RepairKey>,
  failures: string[],
): Promise<RepairKey | null> {
  return askKey().catch((err: unknown) => {
    failures.push(
      `lore-api could not be asked for the repository's CI key, so the \`LORE_INGEST_TOKEN\` repo secret was left as it is: ${errorMessage(err)}`,
    );

    return null;
  });
}

/** Ingest-callback configuration is fail-soft; only the log line differs on success vs. partial failure. */
export function logIngestConfigResult(
  targetRepo: string,
  configFailures: string[],
): void {
  if (configFailures.length === 0) {
    console.log(`[onboard] Configured ingest secrets on ${targetRepo}`);

    return;
  }
  console.error(
    `[onboard] Ingest config incomplete on ${targetRepo}: ${configFailures.join("; ")}`,
  );
}
