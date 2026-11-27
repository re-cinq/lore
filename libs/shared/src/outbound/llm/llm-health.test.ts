import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  checkLlmHealth,
  llmProblems,
  resetLlmHealth,
  watchLlmHealth,
} from "./llm-health.js";

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ data: [{ id: "gpt-a" }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => resetLlmHealth());

describe("llmProblems", () => {
  it("holds LORE_FACT_MODEL=gpt-b is not a model this endpoint serves after a check against an endpoint listing only gpt-a", async () => {
    await checkLlmHealth(
      {
        LORE_LLM_PROVIDER: "openai",
        LORE_FACT_MODEL: "gpt-b",
        OPENAI_API_KEY: "k",
        OPENAI_BASE_URL: baseUrl,
      },
      [],
    );

    expect(llmProblems()).toEqual([
      "LORE_FACT_MODEL=gpt-b is not a model this endpoint serves",
    ]);
  });
});

describe("watchLlmHealth", () => {
  it("logs LORE_FACT_MODEL is not set with the stations prefix once at start when the openai provider has no model", async () => {
    const lines: string[] = [];

    const stop = await watchLlmHealth({
      env: {
        LORE_LLM_PROVIDER: "openai",
        OPENAI_API_KEY: "k",
        OPENAI_BASE_URL: "http://127.0.0.1:9",
      },
      service: "stations",
      log: (line) => lines.push(line),
    });

    stop();

    expect(lines).toEqual([
      "[stations] LORE_FACT_MODEL is not set: the openai provider needs the model or deployment name",
    ]);
  });
});
