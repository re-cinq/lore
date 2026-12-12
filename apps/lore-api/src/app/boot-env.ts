import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  hasExplicitGithubOrgs,
  servesGithubOrg,
} from "@re-cinq/lore-shared/github-orgs.js";
import { ciAuthMode } from "../work/ci-auth-mode.js";
import { configuredTokens } from "../transport/routes/floor/git-credential.js";
import { isTokenEncryptionKey } from "../outbound/secret-cipher.js";
import { sharedTokenQuietDays } from "../transport/http/shared-token-use.js";
import { edgePhasesOf } from "../work/utopia/kind-source.js";

const MIN_FLOOR_GIT_CREDENTIAL_TOKEN_LENGTH = 32;

/** Settings only the new mode uses: any of them set means Step 3 mode is on. The App id, key and installation id and the org also serve Step 2, so they do not signal it. */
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
  enforceTokenEncryptionKey(env.LORE_USER_TOKEN_ENCRYPTION_KEY);
  sharedTokenQuietDays(env);
  enforceEdgeRelations(env);

  if (STEP3_MODE_SIGNALS.some((key) => isSet(env[key]))) {
    enforceStep3Settings(env);
  }
}

/** A relation that may not be an edge, or a phase that is none, stops the start here and not at the first mirror (specs/utopia-graph-mirror FR22.1). Until the switch-over that moves a relation and its reads together is built, a deployment also refuses to start with any relation moved, unless it names itself a preview: with one moved and its reads not, its links would be in neither place a reader looks. */
function enforceEdgeRelations(env: NodeJS.ProcessEnv): void {
  const moved = edgePhasesOf(env).size > 0;

  enforceTrue(
    !moved || env.LORE_UTOPIA_EDGE_PREVIEW === "1",
    Error,
    "LORE_UTOPIA_EDGE_RELATIONS must stay empty: the switch-over that moves a relation and its reads together is not built yet (docs/building-lore/utopia-edge-switchover.md). LORE_UTOPIA_EDGE_PREVIEW=1 allows it on a test deployment",
  );
}

/** A token encryption key that is set must decode to 32 bytes, so a malformed one stops the start instead of failing the first seal, after a Utopia source was created (specs/utopia-graph-mirror FR18.2f). Unset, or only whitespace, it is not used. */
function enforceTokenEncryptionKey(key: string | undefined): void {
  enforceTrue(
    !isSet(key) || isTokenEncryptionKey(key!),
    Error,
    "LORE_USER_TOKEN_ENCRYPTION_KEY must decode to 32 bytes: 64 hexadecimal characters (openssl rand -hex 32) or 32 bytes in base64",
  );
}

const STEP3_REQUIRED_SETTINGS = [
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_INSTALLATION_ID",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "LORE_USER_TOKEN_ENCRYPTION_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
  "GITHUB_ORG",
] as const;

function enforceStep3Settings(env: NodeJS.ProcessEnv): void {
  const multiOrg = hasExplicitGithubOrgs(env);
  const missing = STEP3_REQUIRED_SETTINGS.filter(
    (key) =>
      !isSet(env[key]) && !(multiOrg && key === "GITHUB_APP_INSTALLATION_ID"),
  );

  enforceTrue(
    missing.length === 0,
    Error,
    `Step 3 mode requires these settings, missing: ${missing.join(", ")}`,
  );

  enforceTrue(
    !multiOrg || servesGithubOrg(env, env.GITHUB_ORG ?? ""),
    Error,
    "GITHUB_ORGS must contain GITHUB_ORG (the primary organization)",
  );
}

function isSet(value: string | undefined): boolean {
  return value !== undefined && value.trim() !== "";
}
