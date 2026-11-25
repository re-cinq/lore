import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";

export type CiAuthMode = "identity" | "token";

const SETTING_MODES: Record<string, CiAuthMode> = {
  true: "identity",
  false: "token",
};

/** The CI auth mode the install is set to: `LORE_CI_IDENTITY_TOKENS` true is `identity`, false is `token`; unset is `identity` only when `GITHUB_HOST` is unset too. */
export function ciAuthMode(env: NodeJS.ProcessEnv): CiAuthMode {
  const setting = env.LORE_CI_IDENTITY_TOKENS?.trim() ?? "";

  if (setting === "") {
    return unsetSettingMode(env);
  }
  const mode = Object.hasOwn(SETTING_MODES, setting)
    ? SETTING_MODES[setting]
    : undefined;

  enforceTrue(
    mode,
    Error,
    `LORE_CI_IDENTITY_TOKENS must be "true" or "false", got "${setting}"`,
  );

  return mode;
}

function unsetSettingMode(env: NodeJS.ProcessEnv): CiAuthMode {
  enforceTrue(
    (env.GITHUB_HOST?.trim() ?? "") === "",
    Error,
    "LORE_CI_IDENTITY_TOKENS must be set to true or false when GITHUB_HOST is set",
  );

  return "identity";
}
