import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { openAiModelProblem } from "./openai-model-probe.js";

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === "/unlisted/models") {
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
});
