import { describe, it, expect } from "vitest";
import { z } from "zod";
import type { ServerRoute } from "@hapi/hapi";
import { routeList } from "../route-list.js";
import { bearerScope } from "../http/bearer-scope.js";
import { zodResponse } from "../http/zod-response.js";
import { zodValidate } from "../http/zod-validate.js";
import { generateOpenApi } from "./build-document.js";
import { JsonValueSchema } from "@re-cinq/lore-shared/json-value.js";
import { SDK_ROUTES } from "@re-cinq/lore-sdk/routes.js";
import { untypedNodes } from "./untyped-nodes.js";

function documentOf(
  answer: z.ZodType,
  payload: z.ZodType = z.object({ query: z.string() }),
): ReturnType<typeof generateOpenApi>["document"] {
  const route: ServerRoute = {
    method: "POST",
    path: "/api/__probe__",
    options: zodResponse(
      {
        ...bearerScope("read"),
        validate: { payload: zodValidate(payload) },
      },
      answer,
      { name: "Probe", description: "probe" },
    ),
    handler: () => null,
  };

  return generateOpenApi([route]).document;
}

const probe = { method: "post", path: "/api/__probe__" };

describe("untypedNodes", () => {
  it("finds nothing in an answer of named strings, numbers and an enum", () => {
    const document = documentOf(
      z.object({ id: z.string(), count: z.number(), kind: z.enum(["a", "b"]) }),
    );

    expect(untypedNodes(document, probe)).toEqual([]);
  });

  it("names res200.meta for a z.unknown() field", () => {
    const document = documentOf(
      z.object({ id: z.string(), meta: z.unknown() }),
    );

    expect(untypedNodes(document, probe)).toEqual(["res200.meta"]);
  });

  it("names res200.args for a record of unknown values", () => {
    const document = documentOf(
      z.object({ args: z.record(z.string(), z.unknown()) }),
    );

    expect(untypedNodes(document, probe)).toEqual(["res200.args"]);
  });

  it("names res200.run for a loose object and res200.line for a catchall of unknown", () => {
    const document = documentOf(
      z.object({
        run: z.looseObject({ id: z.string() }),
        line: z.object({ id: z.string() }).catchall(z.unknown()),
      }),
    );

    expect(untypedNodes(document, probe)).toEqual([
      "res200.run",
      "res200.line",
    ]);
  });

  it("names the items of res200.rows for an array of unknown items, and a field inside a union branch", () => {
    const document = documentOf(
      z.object({
        rows: z.array(z.unknown()),
        either: z.union([z.string(), z.object({ deep: z.any() })]),
      }),
    );

    expect(untypedNodes(document, probe)).toEqual([
      "res200.rows[]",
      "res200.either.anyOf[1].deep",
    ]);
  });

  it("names body.extra in the request body", () => {
    const document = documentOf(
      z.object({ ok: z.boolean() }),
      z.object({ name: z.string(), extra: z.unknown() }),
    );

    expect(untypedNodes(document, probe)).toEqual(["body.extra"]);
  });

  it("finds nothing in a record of strings or in a record of JSON values", () => {
    const document = documentOf(
      z.object({
        labels: z.record(z.string(), z.string()),
        args: z.record(z.string(), JsonValueSchema),
      }),
    );

    expect(untypedNodes(document, probe)).toEqual([]);
  });

  it("names res2xx for an operation that declares no 2xx answer", () => {
    const document = documentOf(z.object({ id: z.string() }));
    const responses = document.paths["/api/__probe__"].post.responses;

    delete responses["200"];

    expect(untypedNodes(document, probe)).toEqual(["res2xx"]);
  });

  it("names res200 for a 2xx answer with no JSON content", () => {
    const document = documentOf(z.object({ id: z.string() }));

    document.paths["/api/__probe__"].post.responses["200"] = {
      description: "no content",
    };

    expect(untypedNodes(document, probe)).toEqual(["res200"]);
  });

  it("names body for a declared request body with no JSON schema", () => {
    const document = documentOf(z.object({ id: z.string() }));

    document.paths["/api/__probe__"].post.requestBody = {
      content: { "text/plain": { schema: { type: "string" } } },
    };

    expect(untypedNodes(document, probe)).toEqual(["body"]);
  });

  it("names query.filter for a query parameter of any shape", () => {
    const document = documentOf(z.object({ id: z.string() }));

    document.paths["/api/__probe__"].post.parameters = [
      { in: "query", name: "filter", schema: {} },
    ];

    expect(untypedNodes(document, probe)).toEqual(["query.filter"]);
  });

  it("names res200.owner for a reference to a schema the document lacks", () => {
    const document = documentOf(z.object({ id: z.string() }));

    document.paths["/api/__probe__"].post.responses["200"] = {
      content: {
        "application/json": {
          schema: {
            type: "object",
            properties: { owner: { $ref: "#/components/schemas/Absent" } },
          },
        },
      },
    };

    expect(untypedNodes(document, probe)).toEqual(["res200.owner"]);
  });

  it("answers missing for a route the document lacks", () => {
    const document = documentOf(z.object({ id: z.string() }));

    expect(
      untypedNodes(document, { method: "get", path: "/api/__absent__" }),
    ).toEqual(["missing"]);
  });
});

describe("the routes @re-cinq/lore-sdk calls", () => {
  const { document } = generateOpenApi(routeList(() => null));

  it("are each typed end to end, request and 2xx answers, with no open node", () => {
    const open = SDK_ROUTES.flatMap((route) =>
      untypedNodes(document, route).map(
        (node) => `${route.method.toUpperCase()} ${route.path}: ${node}`,
      ),
    );

    expect(open).toEqual([]);
  });
});
