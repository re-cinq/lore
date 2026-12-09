// Asks lore-api for a repository's own CI key (POST /api/repos/{owner}/{repo}/ci-token), which onboarding and the ingest-secret repair write into the repository's LORE_INGEST_TOKEN secret (FR-492).
import type {
  CiKey,
  RepairKey,
} from "@re-cinq/lore-shared/onboard/onboard-ingest-callback.js";
import { z } from "zod";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";

type Env = Record<string, string | undefined>;

const TIMEOUT_MS = 15_000;

/** A fresh key for the repository. Asked for with LORE_STATION_TOKEN on a token install, lore-api revokes no earlier key at the mint: the older ones go once the repository's CI has used a newer one (#4342). Inside stations LORE_INGEST_TOKEN is the Floor's token, so LORE_STATION_TOKEN, lore-api's, goes first. */
export async function mintRepoCiKey(
  repo: string,
  env: Env = process.env,
  fetchKey: typeof fetch = fetch,
): Promise<CiKey> {
  return parseCiKeyAnswer(await postCiToken(repo, "", env, fetchKey));
}

/** The ingest-secret repair's request (FR-552): lore-api answers the install's CI auth mode, and a fresh key only on an install in token mode. On an install in identity mode it mints, revokes and records nothing. */
export async function askRepairKey(
  repo: string,
  env: Env = process.env,
  fetchKey: typeof fetch = fetch,
): Promise<RepairKey> {
  const res = await postCiToken(repo, "?purpose=repair", env, fetchKey);

  enforceTrue(res.ok, Error, `lore-api answered ${res.status}`);
  const body = REPAIR_ANSWER.parse(await res.json());

  enforceTrue(
    body.ci_auth === "identity" || body.token !== "",
    Error,
    "lore-api answered no key on an install in token mode",
  );

  return { ciAuth: body.ci_auth, token: body.token || null };
}

const REPAIR_ANSWER = z.object({
  token: z.string(),
  ci_auth: z.enum(["identity", "token"]),
});

function postCiToken(
  repo: string,
  query: string,
  env: Env,
  fetchKey: typeof fetch,
): Promise<Response> {
  const apiUrl = env.LORE_API_URL;
  const token = env.LORE_STATION_TOKEN ?? env.LORE_INGEST_TOKEN;

  enforceTrue(apiUrl, Error, "LORE_API_URL is not set");
  enforceTrue(token, Error, "LORE_STATION_TOKEN is not set");
  const url = `${apiUrl.replace(/\/$/, "")}/api/repos/${repo}/ci-token${query}`;

  return fetchKey(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

const CI_KEY_ANSWER = z.object({
  token: z.string().min(1),
  ci_auth: z.enum(["identity", "token"]),
  workflow_moved: z.boolean().optional(),
});

async function parseCiKeyAnswer(res: Response): Promise<CiKey> {
  enforceTrue(res.ok, Error, `lore-api answered ${res.status}`);
  const body = CI_KEY_ANSWER.parse(await res.json());

  return {
    token: body.token,
    ciAuth: body.ci_auth,
    ...(body.workflow_moved === undefined
      ? {}
      : { workflowMoved: body.workflow_moved }),
  };
}
