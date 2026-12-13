import { z } from "zod";

/** A template's name: a bounded, log-safe identifier (letters, digits, `.`, `_`, `-`), since templates are defined by the YAML files in libs/server-core/templates and an unknown name falls back to `default` at lookup. */
export const ContextTemplateSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._-]+$/);

export type ContextTemplate = z.infer<typeof ContextTemplateSchema>;
