import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { openAiModelProbe, openAiModelProblem } from "./openai-model-probe.js";

let server: Server;
let baseUrl: string;

function refused(req: IncomingMessage): boolean {
  const keyedWrong =
    req.headers["x-api-key"] !== "k" || Boolean(req.headers.authorization);
  const keyed = req.url?.startsWith("/keyed") ?? false;

  return keyed && (req.url !== "/keyed/models" || keyedWrong);
}

function bearerRefused(req: IncomingMessage): boolean {
  const bearerWrong =
    req.headers.authorization !== "Bearer k" ||
    req.headers["x-api-key"] !== undefined;
  const bearer = req.url?.startsWith("/bearer") ?? false;

  return bearer && (req.url !== "/bearer/models" || bearerWrong);
}

function redirectedOff(req: IncomingMessage, res: ServerResponse): boolean {
  if (req.url !== "/hop/models") {
    return false;
  }
  res.writeHead(307, { location: `${baseUrl}/keyed/models` }).end();

  return true;
}

beforeAll(async () => {
  server = createServer((req, res) => {
    if (redirectedOff(req, res)) {
      return;
    }

    if (req.url === "/unlisted/models" || refused(req) || bearerRefused(req)) {
      res.statusCode = 404;
      res.end();

      return;
    }
    res.setHeader("content-type", "application/json");

    if (req.url === "/odd/models") {
      res.end(JSON.stringify({ status: "ok" }));

      return;
    }
    res.end(JSON.stringify({ data: [{ id: "gpt-a" }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("openAiModelProblem", () => {
  it("reports LORE_FACT_MODEL=gpt-b missing when the endpoint lists only gpt-a", async () => {
    const problem = await openAiModelProblem({
      baseUrl,
      apiKey: "k",
      model: "gpt-b",
    });

    expect(problem).toEqual(
      "LORE_FACT_MODEL=gpt-b is not a model this endpoint serves",
    );
  });

  it("reports LORE_FACT_MODEL=gpt-b not verified when the endpoint answers 404 to the model list", async () => {
    const problem = await openAiModelProblem({
      baseUrl: `${baseUrl}/unlisted`,
      apiKey: "k",
      model: "gpt-b",
    });

    expect(problem).toEqual(
      "LORE_FACT_MODEL=gpt-b is not verified: the endpoint answered 404 to GET /models",
    );
  });

  it("reports LORE_FACT_MODEL=gpt-b not verified when the endpoint answers 200 with no model list", async () => {
    const problem = await openAiModelProblem({
      baseUrl: `${baseUrl}/odd`,
      apiKey: "k",
      model: "gpt-b",
    });

    expect(problem).toEqual(
      "LORE_FACT_MODEL=gpt-b is not verified: the endpoint's answer to GET /models is not a model list",
    );
  });

  it("reports LORE_FACT_MODEL=gpt-b not verified when the endpoint refuses the connection", async () => {
    const closedServer = createServer();

    await new Promise<void>((resolve) =>
      closedServer.listen(0, "127.0.0.1", resolve),
    );
    const closedPort = (closedServer.address() as AddressInfo).port;

    await new Promise<void>((resolve) => closedServer.close(() => resolve()));

    const problem = await openAiModelProblem({
      baseUrl: `http://127.0.0.1:${closedPort}`,
      apiKey: "k",
      model: "gpt-b",
    });

    expect(problem).toEqual(
      "LORE_FACT_MODEL=gpt-b is not verified: GET /models failed: fetch failed",
    );
  });

  it("asks base/models with the key as Authorization Bearer and no x-api-key when OPENAI_API_KEY_HEADER is unset", async () => {
    const probe = openAiModelProbe({
      LORE_LLM_PROVIDER: "openai",
      LORE_FACT_MODEL: "gpt-a",
      OPENAI_BASE_URL: `${baseUrl}/bearer`,
      OPENAI_API_KEY: "k",
    });

    expect(await openAiModelProblem(probe as NonNullable<typeof probe>)).toBe(
      null,
    );
  });

  it("asks base/models with the key in x-api-key and no Authorization when OPENAI_API_KEY_HEADER is x-api-key, also for a base URL ending in a slash", async () => {
    const probe = openAiModelProbe({
      LORE_LLM_PROVIDER: "openai",
      LORE_FACT_MODEL: "gpt-a",
      OPENAI_BASE_URL: `${baseUrl}/keyed/`,
      OPENAI_API_KEY: "k",
      OPENAI_API_KEY_HEADER: "x-api-key",
    });

    expect(await openAiModelProblem(probe as NonNullable<typeof probe>)).toBe(
      null,
    );
  });

  it("reports LORE_FACT_MODEL=gpt-a not verified when the endpoint redirects while the key is in x-api-key", async () => {
    const probe = openAiModelProbe({
      LORE_LLM_PROVIDER: "openai",
      LORE_FACT_MODEL: "gpt-a",
      OPENAI_BASE_URL: `${baseUrl}/hop`,
      OPENAI_API_KEY: "k",
      OPENAI_API_KEY_HEADER: "x-api-key",
    });

    expect(await openAiModelProblem(probe as NonNullable<typeof probe>)).toBe(
      "LORE_FACT_MODEL=gpt-a is not verified: GET /models failed: fetch failed",
    );
  });
});
