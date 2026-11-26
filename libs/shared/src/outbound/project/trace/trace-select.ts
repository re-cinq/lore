// Which store answers the trace port's reads: `LORE_TRACE_BACKEND` is `lore` (Dgraph, the default), `utopia`, or `both`, where Dgraph answers and every difference from Utopia is logged.

import { enforceTrue } from "../../../lib/enforce.js";
import {
  KnowledgeBackendSchema,
  type KnowledgeBackend,
} from "../../../domain/knowledge-backend.js";
import type { PgPool } from "../../memory-store.js";
import { utopiaReadsFrom } from "../../utopia/utopia-reads.js";
import { utopiaGraphReadsFrom } from "../../utopia/utopia-graph-reads.js";
import type { UtopiaEnv } from "../../utopia/utopia-client.js";
import { PgMirroredDocRecords } from "./mirrored-docs-pg.js";
import { ComparedTrace, type ReportDifference } from "./trace-compared.js";
import { NoGraphTrace, noUtopiaMessage } from "./trace-none.js";
import { UtopiaTrace } from "./trace-utopia.js";
import type { TracePort } from "./trace-port.js";

export function traceBackendOf(env: NodeJS.ProcessEnv): KnowledgeBackend {
  const named = env.LORE_TRACE_BACKEND;

  if (!named) {
    return "lore";
  }
  const backend = KnowledgeBackendSchema.safeParse(named);

  enforceTrue(
    backend.success,
    Error,
    `LORE_TRACE_BACKEND must be lore, utopia or both, not ${named}`,
  );

  return backend.data;
}

/** The port for a backend over Dgraph's (or the null) port; the Utopia port is built only when the backend asks for it. */
export function selectTrace(
  backend: KnowledgeBackend,
  lore: TracePort,
  utopia: () => TracePort,
  report?: ReportDifference,
): TracePort {
  if (backend === "lore") {
    return lore;
  }

  return backend === "utopia"
    ? utopia()
    : new ComparedTrace(lore, utopia(), { report });
}

/** Whether this deployment can read Utopia at all: a reader and a graph reader need its URL and token. */
export function utopiaReadable(env: UtopiaEnv): boolean {
  return Boolean(utopiaReadsFrom(env) && utopiaGraphReadsFrom(env));
}

/** The Utopia port of this deployment, or a port refusing its reads naming the service when it sets no Utopia URL or token. */
export function utopiaTraceFrom(
  env: UtopiaEnv,
  pool: PgPool,
  service: string,
): TracePort {
  const reads = utopiaReadsFrom(env);
  const graph = utopiaGraphReadsFrom(env);

  return reads && graph
    ? new UtopiaTrace(new PgMirroredDocRecords(pool), reads, graph)
    : new NoGraphTrace(service, noUtopiaMessage(service));
}

export interface TraceSelection {
  env: NodeJS.ProcessEnv;
  /** Read only when the backend asks for Utopia. */
  pool: () => PgPool;
  service: string;
}

/** The trace port `LORE_TRACE_BACKEND` selects over Dgraph's (or the null) port. */
export function selectedTrace(
  lore: TracePort,
  { env, pool, service }: TraceSelection,
): TracePort {
  return selectTrace(traceBackendOf(env), lore, () =>
    utopiaTraceFrom(env, pool(), service),
  );
}
