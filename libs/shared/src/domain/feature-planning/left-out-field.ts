import { z } from "zod";
import type { DecompositionResult } from "./decomposition-result.js";

const leftOutSchema = z.object({
  line: z.number(),
  text: z.string().trim().min(1),
  reason: z.string().trim().min(1),
});

export function leftOutField(
  value: unknown,
): Pick<DecompositionResult, "not_ticketed"> {
  const entries = Array.isArray(value)
    ? value.flatMap((entry: unknown) => {
        const parsed = leftOutSchema.safeParse(entry);

        return parsed.success ? [parsed.data] : [];
      })
    : [];

  return entries.length ? { not_ticketed: entries } : {};
}
