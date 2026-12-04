// Every answer is checked against the schema lore-api publishes for it before a method returns it (specs/lore-sdk FR-018). A validator is built from the contract the first time its route answers, never at import.

import { z } from "zod";
import { CONTRACT } from "./generated/contract.js";
import type { JsonSchema } from "./contract-types.js";
import { describe, enforceTrue, LoreError, loreError } from "./lore-error.js";
import type { OperationRef } from "./routes.js";

const validators = new Map<string, z.ZodType>();
let definitions: Record<string, JsonSchema> | null = null;

/** The answer, when it has the shape its route publishes for `status`; a `bad_response` naming the first field that does not. */
export function checkedAnswer(
  operation: OperationRef,
  status: number,
  body: unknown,
): unknown {
  const parsed = validatorFor(operation, status).safeParse(body);

  if (parsed.success) {
    return body;
  }
  const [issue] = parsed.error.issues;

  throw new LoreError({
    code: "bad_response",
    status,
    message: `${describe(operation)} answered ${status} with a body that does not match its schema at ${pathOf(issue.path)}: ${issue.message}`,
  });
}

function validatorFor(operation: OperationRef, status: number): z.ZodType {
  const key = `${describe(operation)} ${status}`;
  const known = validators.get(key);

  if (known) {
    return known;
  }
  const validator = validatorOf(answerSchema(operation, status));

  validators.set(key, validator);

  return validator;
}

/** A validator for one JSON Schema of the contract, its component references resolved. */
export function validatorOf(schema: JsonSchema): z.ZodType {
  return z.fromJSONSchema({
    ...toDefinitions(schema),
    $defs: componentDefinitions(),
  });
}

/** A status the contract does not name for this route is an answer the SDK cannot vouch for. */
function answerSchema(operation: OperationRef, status: number): JsonSchema {
  const answers: Record<string, JsonSchema | undefined> =
    CONTRACT.answers[describe(operation)];
  const schema = answers[String(status)];

  enforceTrue(
    schema,
    loreError("bad_response", { status }),
    `${describe(operation)} answered ${status}, a status its contract does not name`,
  );

  return schema;
}

function componentDefinitions(): Record<string, JsonSchema> {
  definitions ??= toDefinitions(CONTRACT.components);

  return definitions;
}

/** OpenAPI points at `#/components/schemas/X`; a standalone JSON Schema keeps its shared parts under `$defs`. */
function toDefinitions<T>(schema: T): T {
  return JSON.parse(
    JSON.stringify(schema).replaceAll('"#/components/schemas/', '"#/$defs/'),
  ) as T;
}

/** Where in a body a check failed, `issues.0.title`. */
export function pathOf(path: readonly PropertyKey[]): string {
  return path.length === 0 ? "the root" : path.map(String).join(".");
}
