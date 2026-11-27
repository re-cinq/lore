/** Lists the misconfigurations of the LLM provider env that would fail at first use, so a boot check can report them together. */

import {
  envFor,
  openAiLacksModel,
  useNamesProvider,
} from "./select-provider.js";

export function llmConfigProblems(
  env: NodeJS.ProcessEnv,
  uses: readonly string[],
): string[] {
  const processProblems = openAiLacksModel(env)
    ? [
        "LORE_FACT_MODEL is not set: the openai provider needs the model or deployment name",
      ]
    : [];
  const useProblems = uses
    .filter(
      (use) => useNamesProvider(use, env) && openAiLacksModel(envFor(use, env)),
    )
    .map(
      (use) =>
        `LORE_${use.toUpperCase()}_LLM_MODEL and LORE_FACT_MODEL are not set: the ${use} use's openai provider needs the model or deployment name`,
    );

  return [...processProblems, ...useProblems];
}

export function configuredLlmUses(env: NodeJS.ProcessEnv): string[] {
  return Object.keys(env)
    .map((key) => /^LORE_([A-Z0-9_]+)_LLM_PROVIDER$/.exec(key)?.[1])
    .filter((use): use is string => use !== undefined)
    .map((use) => use.toLowerCase());
}
