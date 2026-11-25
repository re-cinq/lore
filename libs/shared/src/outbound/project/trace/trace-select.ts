// Which store answers the trace port's document and listing reads: `LORE_TRACE_BACKEND` is `lore` (Dgraph, the default), `utopia`, or `both`, where Dgraph answers and every difference from Utopia is logged. The coverage, statement, caller and graph-context reads stay on Dgraph whatever it says.

import { enforceTrue } from "../../../lib/enforce.js";
import {
  KnowledgeBackendSchema,
  type KnowledgeBackend,
} from "../../../domain/knowledge-backend.js";
import type { PgPool } from "../../memory-store.js";
import { utopiaReadsFrom } from "../../utopia/utopia-reads.js";
import type { UtopiaEnv } from "../../utopia/utopia-client.js";
import { PgMirroredDocRecords } from "./mirrored-docs-pg.js";
import { ComparedTrace, type ReportDifference } from "./trace-compared.js";
import { NoGraphTrace, noUtopiaMessage } from "./trace-none.js";
import { UtopiaTrace } from "./trace-utopia.js";
import type { TraceDocumentReads, TracePort } from "./trace-port.js";
import { SplitTrace } from "./trace-split.js";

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

/** The port for a backend over Dgraph's (or the null) port; the Utopia reads are built only when the backend asks for them. */
export function selectTrace(
  backend: KnowledgeBackend,
  lore: TracePort,
  utopia: () => TraceDocumentReads,
  report?: ReportDifference,
): TracePort {
  if (backend === "lore") {
    return lore;
  }
  const documents =
    backend === "utopia"
      ? utopia()
      : new ComparedTrace(lore, utopia(), { report });

  return new SplitTrace(documents, lore);
}

/** The Utopia reads of this deployment, or a port refusing them naming the service when it sets no Utopia URL or token. */
export function utopiaTraceFrom(
  env: UtopiaEnv,
  pool: PgPool,
  service: string,
): TraceDocumentReads {
  const reads = utopiaReadsFrom(env);

  return reads
    ? new UtopiaTrace(new PgMirroredDocRecords(pool), reads)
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
