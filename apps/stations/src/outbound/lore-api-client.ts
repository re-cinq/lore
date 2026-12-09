// node:http, not fetch: fetch gives up on a response whose headers take more than five minutes, and lore-api answers a big repo's backfill only once every document is in.

import {
  request as httpRequest,
  type ClientRequest,
  type IncomingMessage,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { bearerJsonHeaders } from "@re-cinq/lore-shared/project/lib/http-auth.js";

/** What lore-api answered one call with, read whole. */
export interface LoreApiAnswer {
  status: number;
  body: string;
}

export interface LoreApiTarget {
  baseUrl: string;
  token?: string;
  timeoutMs: number;
}

const HALF_AN_HOUR_MS = 30 * 60_000;

/** lore-api as this service reaches it, with the stations' own token; null on a deployment that names no lore-api. */
export function loreApiTarget(
  env: NodeJS.ProcessEnv = process.env,
): LoreApiTarget | null {
  const baseUrl = env.LORE_API_URL;

  return baseUrl
    ? {
        baseUrl,
        token: env.LORE_STATION_TOKEN ?? env.LORE_INGEST_TOKEN,
        timeoutMs: HALF_AN_HOUR_MS,
      }
    : null;
}

export function postBackfill(
  target: LoreApiTarget,
  repo: string,
): Promise<LoreApiAnswer> {
  return postLoreApi(target, `/api/repos/${repo}/utopia/backfill`);
}

/** The commit walk of one repo's default branch, for the branch a push named: lore-api skips any other branch itself. */
export function postUtopiaCommits(
  target: LoreApiTarget,
  repo: string,
  branch: string,
): Promise<LoreApiAnswer> {
  return postLoreApi(target, `/api/repos/${repo}/utopia/commits`, { branch });
}

/** The tracker walk of one repo: the issues and pull requests updated since the cursor lore-api holds. */
export function postUtopiaTracker(
  target: LoreApiTarget,
  repo: string,
): Promise<LoreApiAnswer> {
  return postLoreApi(target, `/api/repos/${repo}/utopia/tracker`);
}

/** The push of one repo's tags and published releases. */
export function postUtopiaReleases(
  target: LoreApiTarget,
  repo: string,
): Promise<LoreApiAnswer> {
  return postLoreApi(target, `/api/repos/${repo}/utopia/releases`);
}

/** The ensure of one repo's GitHub webhook: lore-api points it at itself with every required event, and answers its state. */
export function postWebhookEnsure(
  target: LoreApiTarget,
  repo: string,
): Promise<LoreApiAnswer> {
  return postLoreApi(target, `/api/repos/${repo}/webhook/ensure`);
}

/** The webhook of a repo's first onboarding: lore-api stores the repo's own signing secret, sets the webhook as the App, and answers whether it is set. */
export function postOnboardingWebhook(
  target: LoreApiTarget,
  repo: string,
  githubRepo: string = repo,
): Promise<LoreApiAnswer> {
  return postLoreApi(
    target,
    `/api/repos/${repo}/onboarding/webhook`,
    githubRepo === repo ? undefined : { github_repo: githubRepo },
  );
}

/** The check after a repo's onboarding: lore-api sets its webhook, waits for GitHub's ping, and keeps the result with the first ingest's workflows. */
export function postOnboardingValidate(
  target: LoreApiTarget,
  repo: string,
  {
    ingest,
    githubRepo = repo,
  }: {
    ingest: { started: string[]; gaps: { step: string; error: string }[] };
    githubRepo?: string;
  },
): Promise<LoreApiAnswer> {
  return postLoreApi(target, `/api/repos/${repo}/onboarding/validate`, {
    ingest,
    ...githubRepoOf(repo, githubRepo),
  });
}

/** The body field that tells lore-api the name GitHub gives the repository now; left out when the row holds that name. */
function githubRepoOf(
  repo: string,
  githubRepo: string,
): { github_repo?: string } {
  return githubRepo === repo ? {} : { github_repo: githubRepo };
}

/** The move of one repo's webhook secret and CI auth variable: lore-api reconciles it and answers the two steps' state. */
export function postReconcile(
  target: LoreApiTarget,
  repo: string,
): Promise<LoreApiAnswer> {
  return postLoreApi(target, `/api/repos/${repo}/reconcile`);
}

/** The apply of the client's pack repo, under the lease lore-api holds: what a push to it and the catch-up tick both ask for. */
export function postPackSync(target: LoreApiTarget): Promise<LoreApiAnswer> {
  return postLoreApi(target, "/api/pack/sync");
}

/** The `lore/pack` check of one pull request: lore-api lints the repository's `.lore/` at the pull request's head and writes the check run. */
export function postRepoPackCheck(
  target: LoreApiTarget,
  repo: string,
  pullNumber: number,
): Promise<LoreApiAnswer> {
  return postLoreApi(target, `/api/repos/${repo}/pack/check`, {
    pull_number: pullNumber,
  });
}

/** The sync of one repository's own `.lore/` folder at its default branch's head, under the lease lore-api holds. */
export function postRepoPackSync(
  target: LoreApiTarget,
  repo: string,
): Promise<LoreApiAnswer> {
  return postLoreApi(target, `/api/repos/${repo}/pack/sync`);
}

/** The memory walk of the org base, `<org>/memory`, which holds the memories and episodes no onboarded repo owns. */
export function postOrgMemory(target: LoreApiTarget): Promise<LoreApiAnswer> {
  return postLoreApi(target, "/api/utopia/memory");
}

function postLoreApi(
  target: LoreApiTarget,
  path: string,
  body?: Record<string, unknown>,
): Promise<LoreApiAnswer> {
  const url = new URL(`${target.baseUrl}${path}`);
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  const req = send(url, {
    method: "POST",
    headers: bearerJsonHeaders(target.token),
    timeout: target.timeoutMs,
  });

  req.on("timeout", () =>
    req.destroy(new Error(`no answer within ${target.timeoutMs}ms`)),
  );

  return answerTo(req, body === undefined ? undefined : JSON.stringify(body));
}

function answerTo(
  req: ClientRequest,
  body: string | undefined,
): Promise<LoreApiAnswer> {
  return new Promise((resolve, reject) => {
    req.on("response", (res) => {
      readAnswer(res).then(resolve, reject);
    });
    req.on("error", reject);
    req.end(body);
  });
}

async function readAnswer(res: IncomingMessage): Promise<LoreApiAnswer> {
  const chunks: Buffer[] = [];

  for await (const chunk of res) {
    chunks.push(chunk as Buffer);
  }

  return {
    status: res.statusCode ?? 0,
    body: Buffer.concat(chunks).toString("utf8"),
  };
}
