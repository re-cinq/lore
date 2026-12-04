// The places in an operation's request and 2xx answers whose shape the document leaves open, so a client generated from it would type them `unknown` (specs/lore-sdk FR-005, FR-006).

import type { JsonSchema } from "./operation-responses.js";
import type { OpenApiDocument } from "./build-document.js";

/** Keywords that describe a schema without constraining its shape: a schema made only of these accepts anything. */
const ANNOTATIONS = new Set([
  "description",
  "title",
  "examples",
  "example",
  "default",
  "deprecated",
  "readOnly",
  "writeOnly",
  "$schema",
]);

const COMBINATORS = ["anyOf", "oneOf", "allOf"] as const;

export interface OperationRef {
  method: string;
  path: string;
}

type Operation = OpenApiDocument["paths"][string][string];

/** Every open node of the operation, named by where it sits (`body.args{*}`, `res200.items[]`); a route the document lacks is reported as `missing`, and one with no 2xx answer as `res2xx`. */
export function untypedNodes(
  document: OpenApiDocument,
  { method, path }: OperationRef,
): string[] {
  const pathItem = new Map(Object.entries(document.paths)).get(path);
  const operation = pathItem && new Map(Object.entries(pathItem)).get(method);

  return operation ? operationNodes(document, operation) : ["missing"];
}

function operationNodes(
  document: OpenApiDocument,
  operation: Operation,
): string[] {
  const walk = (schema: unknown, at: string) =>
    openNodes(document, schema, at, new Set());
  const answers = okResponses(operation.responses);

  return [
    ...(answers.length === 0 ? ["res2xx"] : []),
    ...answers.flatMap(([code, schema]) => walk(schema, `res${code}`)),
    ...(operation.requestBody
      ? walk(jsonSchemaOf(operation.requestBody), "body")
      : []),
    ...(operation.parameters ?? []).flatMap((parameter) =>
      walk(parameter.schema, `${parameter.in}.${parameter.name}`),
    ),
  ];
}

function okResponses(responses: Record<string, JsonSchema>) {
  return Object.entries(responses)
    .filter(([code]) => code.startsWith("2"))
    .map(([code, response]) => [code, jsonSchemaOf(response)] as const);
}

/** The JSON schema of a response or request body; a body with no JSON content has none. */
function jsonSchemaOf(holder: JsonSchema): unknown {
  const content = holder.content as
    Record<string, { schema?: unknown }> | undefined;

  return content?.["application/json"]?.schema;
}

function openNodes(
  document: OpenApiDocument,
  schema: unknown,
  at: string,
  seen: Set<string>,
): string[] {
  const reference = refOf(schema);

  if (reference !== null) {
    return followRef(document, reference, at, seen);
  }

  if (!isSchemaObject(schema) || isAnything(schema)) {
    return [at];
  }

  return childNodes(schema, at).flatMap(([child, where]) =>
    openNodes(document, child, where, seen),
  );
}

/** A schema reached twice along one path is a recursion, already walked. */
function followRef(
  document: OpenApiDocument,
  reference: string,
  at: string,
  seen: Set<string>,
): string[] {
  return seen.has(reference)
    ? []
    : openNodes(
        document,
        resolveRef(document, reference),
        at,
        new Set(seen).add(reference),
      );
}

function refOf(schema: unknown): string | null {
  return isSchemaObject(schema) && typeof schema.$ref === "string"
    ? schema.$ref
    : null;
}

/** `#/components/schemas/Name` → that schema; a reference the document cannot resolve is undefined, and so reported open. */
function resolveRef(document: OpenApiDocument, reference: string): unknown {
  const name = reference.replace("#/components/schemas/", "");

  return document.components.schemas[name];
}

function isSchemaObject(schema: unknown): schema is JsonSchema {
  return typeof schema === "object" && schema !== null;
}

function isAnything(schema: JsonSchema): boolean {
  return (
    Object.keys(schema).every((key) => ANNOTATIONS.has(key)) ||
    isOpenObject(schema)
  );
}

/** An object whose keys are free and whose values are anything: `z.record(z.string(), z.unknown())`, `.catchall(z.unknown())`, `z.looseObject`. */
function isOpenObject(schema: JsonSchema): boolean {
  const extra = schema.additionalProperties;

  return (
    extra === true ||
    (isSchemaObject(extra) && Object.keys(extra).length === 0) ||
    (schema.type === "object" && !schema.properties && extra === undefined)
  );
}

function childNodes(
  schema: JsonSchema,
  at: string,
): Array<readonly [unknown, string]> {
  const properties = (schema.properties ?? {}) as Record<string, unknown>;
  const extra = schema.additionalProperties;

  return [
    ...COMBINATORS.flatMap((key) =>
      ((schema[key] ?? []) as unknown[]).map(
        (branch, index) => [branch, `${at}.${key}[${index}]`] as const,
      ),
    ),
    ...Object.entries(properties).map(
      ([name, child]) => [child, `${at}.${name}`] as const,
    ),
    ...(schema.items === undefined ? [] : [[schema.items, `${at}[]`] as const]),
    ...(isSchemaObject(extra) ? [[extra, `${at}{*}`] as const] : []),
  ];
}
