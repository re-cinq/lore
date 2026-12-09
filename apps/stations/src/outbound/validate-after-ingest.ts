// After the first ingest is started, asks lore-api to validate the onboarding (webhook, GitHub's round trip, first ingest) and logs what it found. Never raised: onboarding is already done, and the result is kept by lore-api for the repository page.
import type { IngestStart, OnboardingValidation } from "@re-cinq/lore-shared";
import { errorMessage } from "@re-cinq/lore-shared/lib/error-classify.js";
import {
  loreApiTarget,
  postOnboardingValidate,
  type LoreApiTarget,
} from "./lore-api-client.js";

export interface ValidatePoster {
  post(
    repo: string,
    ingest: IngestStart,
  ): Promise<{ status: number; body: string }>;
}

const HTTP_OK = 200;
const CHECK_NAMES: [keyof Omit<OnboardingValidation, "at">, string][] = [
  ["webhook", "webhook"],
  ["roundTrip", "round trip"],
  ["ingestion", "ingestion"],
];

export async function validateAfterIngest(
  lore: ValidatePoster,
  repo: string,
  ingest: IngestStart,
  log: (line: string) => void,
): Promise<void> {
  const answer = await lore.post(repo, ingest);

  if (answer.status !== HTTP_OK) {
    log(
      `${repo} onboarding check not run: lore-api answered ${answer.status}: ${answer.body.slice(0, 300)}`,
    );

    return;
  }
  const validation = JSON.parse(answer.body) as OnboardingValidation;

  for (const [key, name] of CHECK_NAMES) {
    log(
      `${repo} onboarding check: ${name} ${validation[key].status}: ${validation[key].detail}`,
    );
  }
}

/** Through this process's lore-api, when it has one, asked for the row of `repo` and told the name GitHub gives the repository now, on which lore-api calls GitHub (#4341); a lore-api out of reach is logged like any answer that is not a 200. */
export async function validateOnboardingAfterIngest(
  repo: string,
  ingest: IngestStart,
  githubRepo: string = repo,
): Promise<void> {
  const target = loreApiTarget();
  const log = (line: string) => console.log(`[onboarding-check] ${line}`);

  if (!target) {
    log(`${repo} onboarding check not run: no LORE_API_URL`);

    return;
  }
  await validateAfterIngest(posterTo(target, githubRepo), repo, ingest, log);
}

function posterTo(target: LoreApiTarget, githubRepo: string): ValidatePoster {
  return {
    post: (name, started) =>
      postOnboardingValidate(target, name, {
        ingest: started,
        githubRepo,
      }).catch((err: unknown) => ({
        status: 0,
        body: errorMessage(err),
      })),
  };
}
