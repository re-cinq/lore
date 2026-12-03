import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnthropicProvider } from "./anthropic-provider.js";

interface SentRequest {
  url: string;
  apiKeyHeader: string | null;
  authorization: string | null;
  version: string | null;
}

const KEY = "test-key-123";
const CUSTOM_BASE_URL = "https://gateway.example.test/anthropic";

const CALLS = {
  complete: (provider: AnthropicProvider) =>
    provider.complete({ prompt: "hi" }),
  completeWithTool: (provider: AnthropicProvider) =>
    provider.completeWithTool({
      prompt: "hi",
      toolName: "extract",
      toolDescription: "Extract",
      toolSchema: { type: "object" },
    }),
};

function recordRequests(reply: () => Response = messageReply): SentRequest[] {
  const sent: SentRequest[] = [];

  vi.stubGlobal(
    "fetch",
    async (url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);

      sent.push({
        url: String(url),
        apiKeyHeader: headers.get("x-api-key"),
        authorization: headers.get("authorization"),
        version: headers.get("anthropic-version"),
      });

      return reply();
    },
  );

  return sent;
}

function messageReply(): Response {
  return new Response(
    JSON.stringify({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-haiku-5-5",
      content: [
        { type: "text", text: "hello" },
        { type: "tool_use", id: "tu_1", name: "extract", input: { ok: true } },
      ],
      stop_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function unauthorizedReply(): Response {
  return new Response(
    JSON.stringify({
      type: "error",
      error: { type: "authentication_error", message: "invalid x-api-key" },
    }),
    { status: 401, headers: { "content-type": "application/json" } },
  );
}

describe("how the Anthropic provider sends its key", () => {
  beforeEach(() => {
    vi.stubEnv("ANTHROPIC_API_KEY", KEY);
    vi.stubEnv("ANTHROPIC_BASE_URL", "");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "");
    vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "");
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  for (const [name, call] of Object.entries(CALLS)) {
    it(`${name} sends the key as x-api-key, and no Authorization header, to the address ANTHROPIC_BASE_URL names`, async () => {
      vi.stubEnv("ANTHROPIC_BASE_URL", CUSTOM_BASE_URL);
      const sent = recordRequests();

      await call(new AnthropicProvider());

      expect(sent).toEqual([
        {
          url: `${CUSTOM_BASE_URL}/v1/messages`,
          apiKeyHeader: KEY,
          authorization: null,
          version: expect.any(String),
        },
      ]);
    });

    it(`${name} sends what the SDK sends by default, the key as a bearer token, to api.anthropic.com when ANTHROPIC_BASE_URL is unset`, async () => {
      const sent = recordRequests();

      await call(new AnthropicProvider());

      expect(sent).toEqual([
        {
          url: "https://api.anthropic.com/v1/messages",
          apiKeyHeader: null,
          authorization: `Bearer ${KEY}`,
          version: expect.any(String),
        },
      ]);
    });

    it(`${name} leaves the anthropic-version header to the SDK with and without ANTHROPIC_BASE_URL`, async () => {
      const sent = recordRequests();

      await call(new AnthropicProvider());
      vi.stubEnv("ANTHROPIC_BASE_URL", CUSTOM_BASE_URL);
      await call(new AnthropicProvider());

      expect(sent.map((request) => request.version)).toEqual([
        expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        sent[0].version,
      ]);
    });
  }

  it("treats a blank ANTHROPIC_BASE_URL as unset", async () => {
    vi.stubEnv("ANTHROPIC_BASE_URL", "   ");
    const sent = recordRequests();

    await CALLS.complete(new AnthropicProvider());

    expect(sent).toEqual([
      {
        url: "https://api.anthropic.com/v1/messages",
        apiKeyHeader: null,
        authorization: `Bearer ${KEY}`,
        version: expect.any(String),
      },
    ]);
  });

  for (const blankKey of ["", "   "]) {
    it(`sends nothing, and fails as the SDK does without a key, when ANTHROPIC_BASE_URL is set and ANTHROPIC_API_KEY is ${JSON.stringify(blankKey)}`, async () => {
      vi.stubEnv("ANTHROPIC_BASE_URL", CUSTOM_BASE_URL);
      vi.stubEnv("ANTHROPIC_API_KEY", blankKey);
      const sent = recordRequests();

      const outcome = await CALLS.complete(new AnthropicProvider()).then(
        () => "answered",
        (error: unknown) => String(error),
      );

      expect({ outcome, sent }).toEqual({
        outcome: expect.stringContaining(
          "Could not resolve authentication method",
        ),
        sent: [],
      });
    });
  }

  it("sends a key with spaces around it trimmed as x-api-key to the address ANTHROPIC_BASE_URL names", async () => {
    vi.stubEnv("ANTHROPIC_BASE_URL", CUSTOM_BASE_URL);
    vi.stubEnv("ANTHROPIC_API_KEY", `  ${KEY}  `);
    const sent = recordRequests();

    await CALLS.complete(new AnthropicProvider());

    expect(sent).toEqual([
      {
        url: `${CUSTOM_BASE_URL}/v1/messages`,
        apiKeyHeader: KEY,
        authorization: null,
        version: expect.any(String),
      },
    ]);
  });

  it("fails the call when the address ANTHROPIC_BASE_URL names refuses the key", async () => {
    vi.stubEnv("ANTHROPIC_BASE_URL", CUSTOM_BASE_URL);
    recordRequests(unauthorizedReply);

    await expect(CALLS.complete(new AnthropicProvider())).rejects.toThrow(
      /401/,
    );
  });
});
