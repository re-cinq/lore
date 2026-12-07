import { z } from "zod";
import { enforceTrue } from "../lib/enforce.js";

/** Which store a read answers from while Lore and Utopia run side by side (ADR-052 amendment 2026-10-16): every ingest writes to both, and a read chooses. */
export const KnowledgeBackendSchema = z.enum(["lore", "utopia", "both"]);

export type KnowledgeBackend = z.infer<typeof KnowledgeBackendSchema>;

/** What `/api/context` answers from: a knowledge backend through the template assembly, or `lore-v2`, the context builder (#4090) reading Lore's stores. */
export const ContextBackendSchema = z.enum([
  ...KnowledgeBackendSchema.options,
  "lore-v2",
]);

export type ContextBackend = z.infer<typeof ContextBackendSchema>;

/** The store a context backend reads: `lore-v2` reads Lore's. */
export function storeOf(
  backend?: ContextBackend,
): KnowledgeBackend | undefined {
  return backend === "lore-v2" ? "lore" : backend;
}

/** The knowledge layer a project names (#4100): one store for its trace, context, memory and search reads. `both` is no layer: it is the trace comparison `LORE_TRACE_BACKEND=both` asks for while Dgraph runs. */
export const KnowledgeLayerNameSchema = z.enum(["lore", "utopia"]);

export type KnowledgeLayerName = z.infer<typeof KnowledgeLayerNameSchema>;

/** What says an install can read Utopia: the reader is built from its URL and its token (`utopiaReadsFrom`); `LORE_KNOWLEDGE_LAYER` names the install's layer. */
export type UtopiaReaderEnv = Partial<
  Record<
    "UTOPIA_API_URL" | "UTOPIA_TOKEN" | "LORE_KNOWLEDGE_LAYER",
    string | undefined
  >
>;

/** The layer the install names in `LORE_KNOWLEDGE_LAYER`, or none when it is unset or empty; any other value fails naming the variable. */
export function installLayer(
  env: UtopiaReaderEnv = process.env,
): KnowledgeLayerName | undefined {
  const named = env.LORE_KNOWLEDGE_LAYER;

  if (!named) {
    return undefined;
  }
  const layer = KnowledgeLayerNameSchema.safeParse(named);

  enforceTrue(
    layer.success,
    Error,
    `LORE_KNOWLEDGE_LAYER must be lore or utopia, not ${named}`,
  );

  return layer.data;
}

/** The store an install reads when nothing names one: the layer `LORE_KNOWLEDGE_LAYER` names, else Utopia where the install has a Utopia reader, else Lore's own. An install without Utopia then answers from what it ingested; read from Utopia by default, it answered an empty block (seen on a 1.3.0 install on 2026-12-01). */
export function installBackend(
  env: UtopiaReaderEnv = process.env,
): KnowledgeBackend {
  return (
    installLayer(env) ??
    (env.UTOPIA_API_URL && env.UTOPIA_TOKEN ? "utopia" : "lore")
  );
}

/** What a project's store is when the request names none: its `knowledge_layer`, else the install's `LORE_KNOWLEDGE_LAYER`, so the project's trace reads the same store; the older `context_backend` answers only where neither names a layer. */
export function projectBackend(
  settings: {
    knowledgeLayer?: KnowledgeLayerName;
    contextBackend?: KnowledgeBackend;
  },
  env: UtopiaReaderEnv = process.env,
): KnowledgeBackend | undefined {
  return (
    settings.knowledgeLayer ?? installLayer(env) ?? settings.contextBackend
  );
}

/** The request's choice wins, then the project's own (`projectBackend`), then the install's default (`installBackend`). */
export function resolveBackend(
  requested?: KnowledgeBackend,
  repoSetting?: KnowledgeBackend,
  env: UtopiaReaderEnv = process.env,
): KnowledgeBackend {
  return requested ?? repoSetting ?? installBackend(env);
}

/** What a source with no Utopia reader answers in its place: said out loud, never Lore's data under Utopia's name. */
export function noUtopiaReader(source: string): string {
  return `${source}: no Utopia reader yet`;
}

/** A search's answer for a backend. Lore is read unless only Utopia was asked for; Utopia is read through the arm when one is given, else the source says it has no Utopia reader yet. */
export async function searchBackend<T>(
  backend: KnowledgeBackend,
  source: string,
  searchLore: () => Promise<T[]>,
  searchUtopia?: (() => Promise<T[]>) | null,
): Promise<{ results: T[]; notes: string[] }> {
  const readsLore = backend !== "utopia";
  const readsUtopia = backend !== "lore";
  const [lore, utopia] = await Promise.all([
    readsLore ? searchLore() : [],
    readsUtopia && searchUtopia ? searchUtopia() : [],
  ]);
  const notes = readsUtopia && !searchUtopia ? [noUtopiaReader(source)] : [];

  return { results: [...lore, ...utopia], notes };
}
