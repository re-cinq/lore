import { z } from "zod";

/** Any value JSON can carry. Named `JsonValue`, so the OpenAPI document publishes it once as a component the recursion refers to, rather than leaving it open (specs/lore-sdk FR-005). */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export const JsonValueSchema: z.ZodType<JsonValue> = z
  .lazy(() =>
    z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.null(),
      z.array(JsonValueSchema),
      z.record(z.string(), JsonValueSchema),
    ]),
  )
  .meta({ id: "JsonValue" });
