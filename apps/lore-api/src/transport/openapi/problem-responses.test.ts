import { describe, expect, it } from "vitest";
import { lineStartRoute } from "../routes/floor/line-start-route.js";
import { generateOpenApi } from "./build-document.js";

const { document } = generateOpenApi([lineStartRoute(() => null)]);
const PATH = "/api/floor/assembly-lines/{lineId}/start";
const PROBLEM = { $ref: "#/components/schemas/LineStartProblem" };

type Responses = Record<
  string,
  { content?: Record<string, { schema: unknown }>; $ref?: string }
>;

const responses = (
  document.paths[PATH] as unknown as Record<string, { responses: Responses }>
).post.responses;

describe("the line start's OpenAPI contract", () => {
  it("publishes the problem document every refusal carries: type, title, status and detail", () => {
    expect(document.components.schemas.LineStartProblem).toEqual({
      type: "object",
      properties: {
        type: { type: "string" },
        title: { type: "string" },
        status: {
          type: "integer",
          minimum: -9007199254740991,
          maximum: 9007199254740991,
        },
        detail: { type: "string" },
      },
      required: ["type", "title", "status", "detail"],
      additionalProperties: false,
    });
  });

  it("answers 400, 401, 403, 404, 409, 413, 500 and 503 as application/problem+json, and a relayed floor refusal of any other status as the default", () => {
    const asProblem = Object.entries(responses)
      .filter(
        ([, response]) =>
          JSON.stringify(response.content?.["application/problem+json"]) ===
          JSON.stringify({ schema: PROBLEM }),
      )
      .map(([status]) => status);

    expect(asProblem.sort()).toEqual(
      [
        "400",
        "401",
        "403",
        "404",
        "409",
        "413",
        "500",
        "503",
        "default",
      ].sort(),
    );
  });

  it("also describes the 404 of a proxied request, which hapi answers with its own error body, and the shared 429 of the rate limit", () => {
    expect({
      plain404: responses["404"].content?.["application/json"],
      rateLimited: responses["429"],
    }).toEqual({
      plain404: { schema: { $ref: "#/components/schemas/Error" } },
      rateLimited: { $ref: "#/components/responses/RateLimited" },
    });
  });
});
