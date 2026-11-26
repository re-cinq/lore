// The environment a GitHub adapter reads to act as the signed-in person: their stored access token replaces every App credential, so nothing falls back to the App (FR-175, FR-177).

import type { Pool } from "pg";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { freshAccessToken } from "./user-token-refresh.js";
import { storedTokenHolder } from "./stored-token-holder.js";

export interface Caller {
  person: boolean;
  tokenHash: string | null;
}

/** Undefined when the caller is not a person, so the App stays the actor; a person whose token cannot be read is refused rather than acted for with the App. */
export async function personGithubEnv(
  pool: Pool,
  caller: Caller,
): Promise<NodeJS.ProcessEnv | undefined> {
  if (!caller.person) {
    return undefined;
  }

  const accessToken = await storedAccessToken(pool, caller.tokenHash);

  return {
    ...process.env,
    GITHUB_APP_ID: undefined,
    GITHUB_APP_PRIVATE_KEY: undefined,
    GITHUB_APP_INSTALLATION_ID: undefined,
    GITHUB_TOKEN: accessToken,
  };
}

interface SessionRow {
  id: string;
  github_id: string | number | null;
}

const SESSION_ID = `SELECT id, github_id FROM pipeline.api_tokens WHERE token_hash = $1`;

async function storedAccessToken(
  pool: Pool,
  tokenHash: string | null,
): Promise<string> {
  const { rows } = await pool.query<SessionRow>(SESSION_ID, [tokenHash]);

  enforceTrue(
    rows[0] && process.env.LORE_USER_TOKEN_ENCRYPTION_KEY,
    Error,
    "the signed-in person's GitHub token is not available",
  );

  const holder = await storedTokenHolder(pool, rows[0].id, rows[0].github_id);

  // The session is kept: only this request is refused, until the person signs in on the web again (FR-425).
  enforceTrue(
    holder,
    apiError(403),
    "no stored GitHub token for this person: sign in on the web, then try again",
  );

  return freshAccessToken(pool, holder);
}
