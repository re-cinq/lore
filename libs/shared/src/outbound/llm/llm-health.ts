/** Holds the LLM configuration problems found by the last boot check, for /healthz and lore-doctor to read. */

import { configuredLlmUses, llmConfigProblems } from "./llm-config-problems.js";
import { openAiModelProbe, openAiModelProblem } from "./openai-model-probe.js";

const LLM_HEALTH_RECHECK_MS = 60 * 60 * 1000;

let problems: string[] = [];

export function llmProblems(): string[] {
  return [...problems];
}

export function resetLlmHealth(): void {
  problems = [];
}

export async function checkLlmHealth(
  env: NodeJS.ProcessEnv,
  uses: readonly string[],
): Promise<void> {
  const configProblems = llmConfigProblems(env, uses);
  const probe = openAiModelProbe(env);
  const modelProblem = probe ? await openAiModelProblem(probe) : null;

  problems = modelProblem ? [...configProblems, modelProblem] : configProblems;
}

interface LlmHealthWatch {
  env: NodeJS.ProcessEnv;
  service: string;
  log: (line: string) => void;
}

export async function watchLlmHealth(
  watch: LlmHealthWatch,
): Promise<() => void> {
  await checkAndLog(watch);
  const timer = setInterval(
    () => void checkAndLog(watch),
    LLM_HEALTH_RECHECK_MS,
  );

  timer.unref();

  return () => clearInterval(timer);
}

async function checkAndLog({
  env,
  service,
  log,
}: LlmHealthWatch): Promise<void> {
  await checkLlmHealth(env, configuredLlmUses(env));
  llmProblems().forEach((problem) => log(`[${service}] ${problem}`));
}
