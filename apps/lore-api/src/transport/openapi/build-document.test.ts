import type { ServerRoute } from "@hapi/hapi";
import { describe, it, expect } from "vitest";
import { z } from "zod";
import { zodResponse } from "../http/zod-response.js";
import { zodValidate } from "../http/zod-validate.js";
import { bearerScope } from "../http/bearer-scope.js";
import { JsonValueSchema } from "@re-cinq/lore-shared/json-value.js";
import { routeList } from "../route-list.js";
import { generateOpenApi, buildOpenApiDocument } from "./build-document.js";

const { document, coverage } = generateOpenApi(
  routeList(() => null),
  { version: "9.9.9", serverUrl: "https://lore-api.test" },
);
const bodySchema = (op: Record<string, any>) =>
  op?.requestBody?.content?.["application/json"]?.schema;

describe("generateOpenApi — envelope", () => {
  it("is an OpenAPI 3.1 document with info, servers, and the bearerAuth scheme", () => {
    expect(document.openapi).toBe("3.1.0");
    expect(document.info).toMatchObject({
      title: "Lore API",
      version: "9.9.9",
    });
    expect(document.servers).toEqual([{ url: "https://lore-api.test" }]);
    expect(Object.keys(document.components.securitySchemes)).toEqual([
      "bearerAuth",
      "lineStartToken",
    ]);
    expect(document.components.securitySchemes.bearerAuth).toEqual({
      type: "http",
      scheme: "bearer",
    });
  });

  it("buildOpenApiDocument returns just the document", () => {
    expect(buildOpenApiDocument(routeList(() => null)).openapi).toBe("3.1.0");
  });

  it("defaults servers to the relative root when no serverUrl is given", () => {
    expect(buildOpenApiDocument(routeList(() => null)).servers).toEqual([
      { url: "/" },
    ]);
  });
});

describe("generateOpenApi — coverage", () => {
  it("leaves no write route uncovered (every one is schema, lifted, or allowlisted freeform)", () => {
    expect(coverage.uncovered).toEqual([]);
  });

  it("excludes the operational non-API paths", () => {
    expect(coverage.excluded).toEqual(
      expect.arrayContaining(["/healthz", "/dist/lore-code-trace/{artifact*}"]),
    );
    expect(document.paths["/healthz"]).toBeUndefined();
  });

  it("records the tokens POST as documented freeform", () => {
    expect(coverage.freeform).toEqual(
      expect.arrayContaining(["POST /api/tokens"]),
    );
  });

  it("records the lifted agent-definitions domain schema", () => {
    expect(coverage.lifted).toEqual(
      expect.arrayContaining([
        "POST /api/repos/{owner}/{repo}/agent-definitions",
      ]),
    );
  });
});

describe("generateOpenApi — request bodies", () => {
  it("renders the memory discriminated union as oneOf", () => {
    expect(bodySchema(document.paths["/api/memory"].post)).toMatchObject({
      oneOf: expect.any(Array),
    });
    expect(
      bodySchema(document.paths["/api/memory"].post).$schema,
    ).toBeUndefined();
  });

  it("carries required fields through for a flat covered route (ingest)", () => {
    const schema = bodySchema(document.paths["/api/ingest"].post);

    expect(schema.required).toContain("repo");
    expect(schema.properties.repo).toMatchObject({ type: "string" });
  });

  it("lifts the agents zod schema (name is a kebab-case string)", () => {
    const schema = bodySchema(
      document.paths["/api/repos/{owner}/{repo}/agent-definitions"].post,
    );

    expect(schema.properties.name).toMatchObject({ type: "string" });
  });

  it("documents the tokens POST as a permissive object", () => {
    expect(bodySchema(document.paths["/api/tokens"].post)).toEqual({
      type: "object",
      additionalProperties: true,
    });
  });
});

describe("generateOpenApi — methods, scope, security", () => {
  it("expands method:* routes to their real verbs", () => {
    expect(Object.keys(document.paths["/api/tokens"]).sort()).toEqual([
      "get",
      "post",
    ]);
  });

  it("merges verbs at a shared path and normalizes the optional param", () => {
    const p =
      document.paths["/api/repos/{owner}/{repo}/agent-definitions/{name}"];

    expect(Object.keys(p).sort()).toEqual(["delete", "get", "put"]);
    expect(p.get.description).toMatch(/optional/i);
    expect(p.get.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "name", in: "path", required: true }),
      ]),
    );
  });

  it("lists the search-context query fields as query parameters, query required and limit optional", () => {
    const { parameters } = document.paths["/api/search-context"].get;

    expect(parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "query", in: "query", required: true }),
        expect.objectContaining({
          name: "limit",
          in: "query",
          required: false,
        }),
      ]),
    );
  });

  it("publishes the loop switch's key as the enum of loop kinds its params schema names", () => {
    const key = document.paths[
      "/api/repos/{owner}/{repo}/loops/{key}"
    ].put.parameters?.find((parameter) => parameter.name === "key");

    expect(key).toEqual({
      name: "key",
      in: "path",
      required: true,
      schema: {
        type: "string",
        enum: [
          "implementation",
          "review",
          "merge",
          "triage",
          "upkeep",
          "digest",
          "tickets",
        ],
      },
    });
  });

  it("publishes a path parameter as a string where the route declares no params schema", () => {
    const { document: probed } = generateOpenApi([
      {
        method: "GET",
        path: "/api/probe/{slug}",
        options: zodResponse({}, z.object({ ok: z.boolean() }), {
          name: "ProbeSlugAnswer",
          description: "probe",
        }),
        handler: () => null,
      },
    ]);

    expect(probed.paths["/api/probe/{slug}"].get.parameters).toEqual([
      { name: "slug", in: "path", required: true, schema: { type: "string" } },
    ]);
  });

  it("carries per-route scope and rate-limit bucket as extensions", () => {
    expect(document.paths["/api/memory"].post).toMatchObject({
      "x-required-scope": "write",
      "x-rate-limit-bucket": "default",
      security: [{ bearerAuth: [] }],
    });
    expect(document.paths["/api/task"].post).toMatchObject({
      "x-required-scope": "task",
      "x-rate-limit-bucket": "task",
    });
  });

  it("marks HMAC webhook operations as public (security: []) in the webhook bucket", () => {
    expect(document.paths["/api/webhook/slack"].post).toMatchObject({
      security: [],
      "x-rate-limit-bucket": "webhook",
    });
    expect(
      document.paths["/api/webhook/slack"].post["x-required-scope"],
    ).toBeUndefined();
  });
});

describe("generateOpenApi — a route that checks its own bearer", () => {
  const route = (
    path: string,
    ownBearer?: { scheme: string; description: string },
  ) => ({
    method: "POST" as const,
    path,
    options: zodResponse(
      { auth: false as const },
      z.object({ ok: z.boolean() }),
      {
        name: `Answer${path.length}`,
        ...(ownBearer ? { ownBearer } : {}),
      },
    ),
    handler: () => ({ ok: true }),
  });
  const { document: own } = generateOpenApi([
    route("/api/own-bearer", {
      scheme: "ownToken",
      description: "The route's own shared token",
    }),
    route("/api/no-bearer"),
  ]);

  it("requires the route's own bearer scheme on its operation and declares that scheme beside bearerAuth", () => {
    expect({
      security: own.paths["/api/own-bearer"].post.security,
      schemes: own.components.securitySchemes,
    }).toEqual({
      security: [{ ownToken: [] }],
      schemes: {
        bearerAuth: { type: "http", scheme: "bearer" },
        ownToken: {
          type: "http",
          scheme: "bearer",
          description: "The route's own shared token",
        },
      },
    });
  });

  it("leaves an auth: false route that declares no bearer of its own public, with an empty security list", () => {
    expect(own.paths["/api/no-bearer"].post.security).toEqual([]);
  });

  it("requires the line-start token, not a Lore API token, on the outside service's line start", () => {
    expect({
      security:
        document.paths["/api/floor/assembly-lines/{lineId}/start"].post
          .security,
      scheme: document.components.securitySchemes.lineStartToken,
    }).toEqual({
      security: [{ lineStartToken: [] }],
      scheme: {
        type: "http",
        scheme: "bearer",
        description: expect.stringContaining("LORE_LINE_START_TOKEN"),
      },
    });
  });
});

describe("generateOpenApi — tag grouping", () => {
  it("declares the sidebar categories in canonical order, only those in use", () => {
    expect(document.tags.map((t) => t.name)).toEqual([
      "Context",
      "Memory",
      "Tasks",
      "Repositories",
      "Plans",
      "Agents",
      "Packs",
      "Ingestion",
      "Traceability",
      "Webhooks",
      "Analytics",
      "Tokens",
      "Inbox",
      "Meta",
    ]);
    expect(document.tags.every((t) => t.description.length > 0)).toBe(true);
  });

  it("tags a representative operation from each resource", () => {
    expect(document.paths["/api/task"].post.tags).toEqual(["Tasks"]);
    expect(document.paths["/api/memory"].post.tags).toEqual(["Memory"]);
    expect(document.paths["/api/context"].get.tags).toEqual(["Context"]);
    expect(document.paths["/api/repos"].get.tags).toEqual(["Repositories"]);
    expect(document.paths["/api/repos/{owner}/{repo}/plans"].get.tags).toEqual([
      "Plans",
    ]);
    expect(
      document.paths["/api/repos/{owner}/{repo}/agent-definitions"].post.tags,
    ).toEqual(["Agents"]);
    expect(
      document.paths["/api/repos/{owner}/{repo}/ingest-graph"].post.tags,
    ).toEqual(["Ingestion"]);
    expect(
      document.paths["/api/repos/{owner}/{repo}/impact"].post.tags,
    ).toEqual(["Traceability"]);
    expect(document.paths["/api/webhook/slack"].post.tags).toEqual([
      "Webhooks",
    ]);
    expect(document.paths["/api/tokens"].post.tags).toEqual(["Tokens"]);
    expect(document.paths["/api/openapi.json"].get.tags).toEqual(["Meta"]);
  });
});

describe("generateOpenApi — responses", () => {
  it("references the shared error envelope for a write route", () => {
    const responses = document.paths["/api/memory"].post.responses;

    expect(responses["400"]).toEqual({
      $ref: "#/components/responses/BadRequest",
    });
    expect(responses["401"]).toEqual({
      $ref: "#/components/responses/Unauthorized",
    });
    expect(responses["429"]).toEqual({
      $ref: "#/components/responses/RateLimited",
    });
    expect(document.components.schemas.Error).toMatchObject({
      required: ["error"],
    });
  });
});

describe("generateOpenApi — named recursive schemas", () => {
  const Tree: z.ZodType<{ name: string; children: unknown[] }> = z
    .lazy(() => z.object({ name: z.string(), children: z.array(Tree) }))
    .meta({ id: "ProbeTree" });

  const routeAnswering = (path: string, answer: z.ZodType): ServerRoute => ({
    method: "GET",
    path,
    options: zodResponse({}, answer, {
      name: `${path.slice(5)}Answer`,
      description: "probe",
    }),
    handler: () => null,
  });

  it("publishes ProbeTree once under components.schemas and points both routes' references at it", () => {
    const { document: probed } = generateOpenApi([
      routeAnswering("/api/one", z.object({ root: Tree })),
      routeAnswering("/api/two", z.object({ trees: z.array(Tree) })),
    ]);
    const json = JSON.stringify(probed);

    expect(probed.components.schemas.ProbeTree).toEqual({
      type: "object",
      properties: {
        name: { type: "string" },
        children: {
          type: "array",
          items: { $ref: "#/components/schemas/ProbeTree" },
        },
      },
      required: ["name", "children"],
      additionalProperties: false,
    });
    expect([
      json.includes("#/definitions/"),
      json.includes('"definitions"'),
    ]).toEqual([false, false]);
  });

  it("keeps an answer's own field named definitions where it is", () => {
    const { document: probed } = generateOpenApi([
      routeAnswering("/api/glossary", z.object({ definitions: z.string() })),
    ]);

    expect(probed.components.schemas.glossaryAnswer).toMatchObject({
      properties: { definitions: { type: "string" } },
      required: ["definitions"],
    });
  });

  it("publishes JsonValue once under components.schemas for a record of JSON values", () => {
    const { document: probed } = generateOpenApi([
      routeAnswering(
        "/api/args",
        z.object({ args: z.record(z.string(), JsonValueSchema) }),
      ),
    ]);

    expect([
      probed.components.schemas.argsAnswer,
      Object.keys(probed.components.schemas).filter((name) =>
        name.startsWith("__schema"),
      ),
    ]).toEqual([
      {
        type: "object",
        properties: {
          args: {
            type: "object",
            propertyNames: { type: "string" },
            additionalProperties: { $ref: "#/components/schemas/JsonValue" },
          },
        },
        required: ["args"],
        additionalProperties: false,
      },
      [],
    ]);
  });

  it("refuses ProbeTwin published under one id with two different shapes", () => {
    const TwinA: z.ZodType<{ a: unknown[] }> = z
      .lazy(() => z.object({ a: z.array(TwinA) }))
      .meta({ id: "ProbeTwin" });
    const TwinB: z.ZodType<{ b: unknown[] }> = z
      .lazy(() => z.object({ b: z.array(TwinB) }))
      .meta({ id: "ProbeTwin" });

    expect(() =>
      generateOpenApi([
        routeAnswering("/api/twina", z.object({ tree: TwinA })),
        routeAnswering("/api/twinb", z.object({ tree: TwinB })),
      ]),
    ).toThrow(
      new Error(
        'openapi: schema "ProbeTwin" is defined with two different shapes (at twinbAnswer)',
      ),
    );
  });

  it("refuses an unnamed recursive request body, naming POST /api/four", () => {
    const Unnamed: z.ZodType<{ next: unknown }> = z.lazy(() =>
      z.object({ next: Unnamed.nullable() }),
    );
    const route: ServerRoute = {
      method: "POST",
      path: "/api/four",
      options: zodResponse(
        {
          ...bearerScope("write"),
          validate: { payload: zodValidate(z.object({ chain: Unnamed })) },
        },
        z.object({ ok: z.boolean() }),
        { name: "fourAnswer", description: "probe" },
      ),
      handler: () => null,
    };

    expect(() => generateOpenApi([route])).toThrow(
      new Error(
        'openapi: a recursive schema in "POST /api/four" has no name; give it .meta({ id: "<Name>" }) so the document can publish it as a component',
      ),
    );
  });

  it("refuses an unnamed recursive schema, naming the route that carries it", () => {
    const Unnamed: z.ZodType<{ next: unknown }> = z.lazy(() =>
      z.object({ next: Unnamed.nullable() }),
    );

    expect(() =>
      generateOpenApi([
        routeAnswering("/api/three", z.object({ chain: Unnamed })),
      ]),
    ).toThrow(
      new Error(
        'openapi: a recursive schema in "threeAnswer" has no name; give it .meta({ id: "<Name>" }) so the document can publish it as a component',
      ),
    );
  });
});

describe("generateOpenApi — version", () => {
  it("names version 0.0.0 when generated with no version, as the committed openapi.json is", () => {
    const { document: unversioned } = generateOpenApi([]);

    expect(unversioned.info.version).toBe("0.0.0");
  });
});
