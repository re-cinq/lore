// zod writes a recursive schema as a local `definitions` block referred to by `#/definitions/<id>`, which means nothing once the schema is embedded in an OpenAPI document. Each such definition is moved to `components.schemas` under its id, and every reference to it pointed there.

import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { JsonSchema } from "./operation-responses.js";

const LOCAL = "#/definitions/";
const COMPONENT = "#/components/schemas/";

/** Hoists the definitions of every component and every operation into `schemas`, in place. A refusal of an unnamed recursion names its component, or its operation as `METHOD /path`. */
export function hoistDefinitions(
  schemas: Record<string, JsonSchema>,
  paths: Record<string, Record<string, unknown>>,
): void {
  const carriers = [
    ...Object.entries(schemas),
    ...Object.entries(paths).flatMap(([path, pathItem]) =>
      Object.entries(pathItem).map(
        ([method, operation]) =>
          [`${method.toUpperCase()} ${path}`, operation] as const,
      ),
    ),
  ];

  for (const [carrier, holder] of carriers) {
    hoistFrom(holder, carrier, schemas);
  }
}

function hoistFrom(
  node: unknown,
  carrier: string,
  schemas: Record<string, JsonSchema>,
): void {
  if (typeof node !== "object" || node === null) {
    return;
  }

  if (isObject(node)) {
    enforceNamedRecursion(node, carrier);
    hoistOwnDefinitions(node, carrier, schemas);
  }

  for (const [key, child] of Object.entries(node)) {
    childSchemas(key, child).forEach((schema) =>
      hoistFrom(schema, carrier, schemas),
    );
  }
}

/** `properties` maps field names to schemas: its values are walked, never the map itself, so a field named `definitions` or `$ref` stays a field. */
function childSchemas(key: string, child: unknown): unknown[] {
  return key === "properties" && isObject(child)
    ? Object.values(child)
    : [child];
}

function hoistOwnDefinitions(
  node: Record<string, unknown>,
  carrier: string,
  schemas: Record<string, JsonSchema>,
): void {
  const definitions = node.definitions;

  if (!isObject(definitions)) {
    return;
  }
  delete node.definitions;

  for (const [name, definition] of Object.entries(definitions)) {
    enforceTrue(!name.startsWith("__schema"), Error, unnamedRecursion(carrier));
    hoistFrom(definition, carrier, schemas);
    enforceOneShape(schemas, name, definition as JsonSchema, carrier);
    schemas[name] = definition as JsonSchema;
  }
}

/** A `$ref` is rewritten when it points into the local block; `#` alone is zod's spelling of an unnamed schema referring to itself. */
function enforceNamedRecursion(
  node: Record<string, unknown>,
  carrier: string,
): void {
  const reference = node.$ref;

  if (typeof reference !== "string") {
    return;
  }
  enforceTrue(reference !== "#", Error, unnamedRecursion(carrier));

  if (reference.startsWith(LOCAL)) {
    node.$ref = COMPONENT + reference.slice(LOCAL.length);
  }
}

function enforceOneShape(
  schemas: Record<string, JsonSchema>,
  name: string,
  definition: JsonSchema,
  carrier: string,
): void {
  const existing = schemas[name];

  enforceTrue(
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Record<string,_> hides that an unregistered name reads back undefined.
    existing === undefined ||
      JSON.stringify(existing) === JSON.stringify(definition),
    Error,
    `openapi: schema "${name}" is defined with two different shapes (at ${carrier})`,
  );
}

function unnamedRecursion(carrier: string): string {
  return `openapi: a recursive schema in "${carrier}" has no name; give it .meta({ id: "<Name>" }) so the document can publish it as a component`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
