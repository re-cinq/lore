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

/** One write of the callback: whether it was attempted, and whether GitHub confirmed it. */
export interface StepResult {
  tried: boolean;
  succeeded: boolean;
}

/** What the callback did, write by write, with the install's CI auth mode when lore-api answered it. */
export interface CallbackSteps {
  ingestUrl: StepResult;
  ciAuth: StepResult;
  secret: StepResult;
  ciAuthMode: string | null;
}

const NOT_TRIED: StepResult = { tried: false, succeeded: false };

/** Point the repo's workflows back at Lore, BEFORE the PR opens so a failure here is still reportable in the PR body. An unset value is never written as an empty variable — that would leave lore-ingest.yml failing on a blank URL while looking configured. */
export async function configureIngestCallback(
  settings: IngestCallbackSettings,
  ciKey: CiKeySource,
): Promise<string[]> {
  return (await configureIngestCallbackSteps(settings, ciKey)).failures;
}

/** The same configuration, also answering which writes were tried and which GitHub confirmed (#4341). */
export async function configureIngestCallbackSteps(
  settings: IngestCallbackSettings,
  ciKey: CiKeySource,
): Promise<{ failures: string[]; steps: CallbackSteps }> {
  const failures: string[] = [];
  const ingestUrl = await setIngestVariable(settings, failures);
  const key = await setIngestSecret(settings, ciKey, failures);

  return { failures, steps: { ingestUrl, ...key } };
}

async function setIngestVariable(
  settings: IngestCallbackSettings,
  failures: string[],
): Promise<StepResult> {
  const url = process.env.LORE_INGEST_URL || "";
  const gap = ingestUrlGap(url);

  if (gap) {
    failures.push(gap);

    return NOT_TRIED;
  }

  return setRepoValue(
    { name: "LORE_INGEST_URL", kind: "variable", value: url },
    (n, v) => settings.setRepoVariable(n, v),
    failures,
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
): Promise<Omit<CallbackSteps, "ingestUrl">> {
  const key = await mintedKey(ciKey, failures);

  if (!key) {
    return { ciAuth: NOT_TRIED, secret: NOT_TRIED, ciAuthMode: null };
  }
  const ciAuth = await setRepoValue(
    { name: "LORE_CI_AUTH", kind: "variable", value: key.ciAuth },
    (n, v) => settings.setRepoVariable(n, v),
    failures,
  );
  const secret =
    key.ciAuth === "identity"
      ? NOT_TRIED
      : await triedSecret(settings, key.token, failures);

  return { ciAuth, secret, ciAuthMode: key.ciAuth };
}

async function triedSecret(
  settings: IngestCallbackSettings,
  token: string,
  failures: string[],
): Promise<StepResult> {
  return {
    tried: true,
    succeeded: await setIngestTokenSecret(settings, token, failures),
  };
}

/** Writes the repository's key; true when GitHub confirmed the write. A write that failed is reported with what is known about the two keys. */
async function setIngestTokenSecret(
  settings: IngestCallbackSettings,
  token: string,
  failures: string[],
): Promise<boolean> {
  const { succeeded } = await setRepoValue(
    { name: "LORE_INGEST_TOKEN", kind: "secret", value: token },
    (n, v) => settings.setRepoSecret(n, v),
    failures,
  );

  if (!succeeded) {
    failures.push(SECRET_WRITE_UNCONFIRMED);
  }

  return succeeded;
}

/** A failed write does not say what the secret holds: GitHub cannot be asked, and an answer that was lost may follow a write that landed. lore-api revokes no earlier key when it mints one for the stations' own token (#4342), so either key the secret holds still works, and the one the repository's CI sends next is the one it holds. */
const SECRET_WRITE_UNCONFIRMED =
  "Lore revoked no earlier CI key when it minted the new one (as long as the stations use their own `LORE_STATION_TOKEN`), GitHub may or may not have stored the new key, and the repository's next CI run shows which key it sends";

type RepoValue = {
  name: string;
  kind: "variable" | "secret";
  value: string;
};

async function setRepoValue(
  { name, kind, value }: RepoValue,
  set: (name: string, value: string) => Promise<void>,
  failures: string[],
): Promise<StepResult> {
  try {
    await set(name, value);

    return { tried: true, succeeded: true };
  } catch (err) {
    failures.push(
      `the \`${name}\` repo ${kind} could not be set: ${errorMessage(err)}`,
    );

    return { tried: true, succeeded: false };
  }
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
  const keyWritten = await setIngestTokenSecret(settings, key.token, failures);

  return { failures, ciAuth: key.ciAuth, keyWritten };
}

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
