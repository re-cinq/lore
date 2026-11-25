import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { ciAuthMode } from "../work/ci-auth-mode.js";
import { configuredTokens } from "../transport/routes/floor/git-credential.js";

const MIN_FLOOR_GIT_CREDENTIAL_TOKEN_LENGTH = 32;

const STEP3_REQUIRED_SETTINGS = [
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_INSTALLATION_ID",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "LORE_USER_TOKEN_ENCRYPTION_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
  "GITHUB_OAUTH_CLIENT_ID",
  "GITHUB_OAUTH_CLIENT_SECRET",
  "GITHUB_ORG",
] as const;

/** Settings only the new mode uses: any of them set means Step 3 mode is on. The App id, key and installation id, the OAuth app and the org also serve Step 2, so they do not signal it. */
const STEP3_MODE_SIGNALS = [
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "LORE_USER_TOKEN_ENCRYPTION_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
] as const;

/** What lore-api refuses to boot with: a floor git-credential bearer, which the in-cluster route trusts to mint GitHub tokens, too short to resist guessing. Unset is allowed, the route then answers 503. */
export function enforceBootEnv(env: NodeJS.ProcessEnv): void {
  enforceTrue(
    configuredTokens(env.FLOOR_GIT_CREDENTIAL_TOKEN).every(
      (token) => token.length >= MIN_FLOOR_GIT_CREDENTIAL_TOKEN_LENGTH,
    ),
    Error,
    `FLOOR_GIT_CREDENTIAL_TOKEN must be at least ${MIN_FLOOR_GIT_CREDENTIAL_TOKEN_LENGTH} characters`,
  );

  ciAuthMode(env);

  if (STEP3_MODE_SIGNALS.some((key) => isSet(env[key]))) {
    const missing = STEP3_REQUIRED_SETTINGS.filter((key) => !isSet(env[key]));

    enforceTrue(
      missing.length === 0,
      Error,
      `Step 3 mode requires these settings, missing: ${missing.join(", ")}`,
    );
  }
}

function isSet(value: string | undefined): boolean {
  return value !== undefined && value.trim() !== "";
}
