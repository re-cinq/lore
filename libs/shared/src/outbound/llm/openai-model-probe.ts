/** Tells whether an OpenAI-compatible endpoint serves the configured fact model. */

import { z } from "zod";
import { selectsOpenAi } from "./select-provider.js";

export interface ModelProbe {
  baseUrl: string;
  apiKey: string;
  model: string;
}

const modelListSchema = z.object({
  data: z.array(z.object({ id: z.string() })),
});

export function openAiModelProbe(env: NodeJS.ProcessEnv): ModelProbe | null {
  const { LORE_FACT_MODEL: model, OPENAI_BASE_URL: baseUrl } = env;

  if (!selectsOpenAi(env) || !model || !baseUrl) {
    return null;
  }

  return { baseUrl, apiKey: env.OPENAI_API_KEY ?? "", model };
}

export async function openAiModelProblem(
  probe: ModelProbe,
): Promise<string | null> {
  const response = await requestModels(probe);

  if (response instanceof Error) {
    return `LORE_FACT_MODEL=${probe.model} is not verified: GET /models failed: ${response.message}`;
  }

  if (!response.ok) {
    return `LORE_FACT_MODEL=${probe.model} is not verified: the endpoint answered ${response.status} to GET /models`;
  }
  const { success, data: modelList } = modelListSchema.safeParse(
    await response.json(),
  );

  if (!success) {
    return `LORE_FACT_MODEL=${probe.model} is not verified: the endpoint's answer to GET /models is not a model list`;
  }

  return modelList.data.some((entry) => entry.id === probe.model)
    ? null
    : `LORE_FACT_MODEL=${probe.model} is not a model this endpoint serves`;
}

function requestModels(probe: ModelProbe): Promise<Response | Error> {
  return fetch(`${probe.baseUrl}/models`, {
    headers: { Authorization: `Bearer ${probe.apiKey}` },
    signal: AbortSignal.timeout(10_000),
  }).catch((error: unknown) =>
    error instanceof Error ? error : new Error(String(error)),
  );
}
