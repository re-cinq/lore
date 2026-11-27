import { Server } from "@hapi/hapi";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkLlmHealth,
  resetLlmHealth,
} from "../../outbound/llm/llm-health.js";
import { healthRoute } from "./health-route.js";

describe("healthRoute", () => {
  afterEach(() => {
    resetLlmHealth();
  });

  it("answers 200 degraded with the llm problem when LORE_FACT_MODEL is unset for the openai provider", async () => {
    const server = new Server();

    server.route(healthRoute(async () => ({ database: { connected: true } })));
    await checkLlmHealth(
      {
        LORE_LLM_PROVIDER: "openai",
        OPENAI_API_KEY: "k",
        OPENAI_BASE_URL: "http://127.0.0.1:9",
      },
      [],
    );

    const res = await server.inject({ method: "GET", url: "/healthz" });

    expect({ statusCode: res.statusCode, result: res.result }).toMatchObject({
      statusCode: 200,
      result: {
        status: "degraded",
        database: { connected: true },
        llm: {
          problems: [
            "LORE_FACT_MODEL is not set: the openai provider needs the model or deployment name",
          ],
        },
      },
    });
  });
});
