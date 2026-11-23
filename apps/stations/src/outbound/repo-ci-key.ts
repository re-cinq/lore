// Asks lore-api for a repository's own CI key (POST /api/repos/{owner}/{repo}/ci-token), which onboarding and the ingest-secret repair write into the repository's LORE_INGEST_TOKEN secret (FR-492).
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";

type Env = Record<string, string | undefined>;

const TIMEOUT_MS = 15_000;

/** A fresh key for the repository; lore-api revokes the repository's earlier ones. Inside stations LORE_INGEST_TOKEN is the Floor's token, so LORE_STATION_TOKEN, lore-api's, goes first. */
export async function mintRepoCiKey(
  repo: string,
  env: Env = process.env,
  fetchKey: typeof fetch = fetch,
): Promise<string> {
  const apiUrl = env.LORE_API_URL;
  const token = env.LORE_STATION_TOKEN ?? env.LORE_INGEST_TOKEN;

  enforceTrue(apiUrl, Error, "LORE_API_URL is not set");
  enforceTrue(token, Error, "LORE_STATION_TOKEN is not set");
  const res = await fetchKey(
    `${apiUrl.replace(/\/$/, "")}/api/repos/${repo}/ci-token`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );

  enforceTrue(res.ok, Error, `lore-api answered ${res.status}`);

  return ((await res.json()) as { token: string }).token;
}
