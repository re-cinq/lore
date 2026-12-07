// Project composition for a service that holds no Dgraph client: the graph is optional, so an unset LORE_DGRAPH_HTTP composes a stub naming the service if a port unexpectedly reaches for it, and a trace port whose caller reads answer empty. The project's knowledge layer (its `settings.knowledge_layer`, else the install's `LORE_KNOWLEDGE_LAYER`, else `LORE_TRACE_BACKEND`) chooses who answers the document and listing reads.

import { createDgraphClient } from "../dgraph-client.js";
import { createProject } from "./lib/project-factory.js";
import { NoGraphTrace, noGraphMessage } from "./trace/trace-none.js";
import { DgraphTrace } from "./trace/trace-dgraph.js";
import {
  selectedTrace,
  traceBackendFor,
  utopiaReadable,
} from "./trace/trace-select.js";
import { projectLayerOf } from "./knowledge/project-layer.js";
import { deferredTrace } from "./trace/trace-deferred.js";
import type { KnowledgeLayerName } from "../../domain/knowledge-backend.js";
import type { TracePort } from "./trace/trace-port.js";
import type { ProjectProviders } from "./lib/providers.js";
import type { Project } from "./lib/project.js";
import type { DgraphClientPort, PgPool } from "../memory-store.js";

export interface GraphlessDeps {
  pool: PgPool;
  /** Names the service in the throw a graph read would hit, e.g. `stations`. */
  service: string;
  providers: ProjectProviders;
  /** Overrides the process environment the GitHub adapter reads, e.g. to act as a person. */
  env?: NodeJS.ProcessEnv;
}

export function createGraphlessProject(
  repo: string,
  { pool, service, providers, env }: GraphlessDeps,
): Promise<Project> {
  const dgraph = createDgraphClient(process.env);
  const trace = providers.trace ?? projectTrace(repo, service, pool, dgraph);

  return createProject(repo, pool, dgraph ?? refusingGraph(service), {
    providers: { ...providers, trace },
    env,
  });
}

/** The repository's trace port, chosen at its first read by the layer its settings name (`projectLayerOf`); a backend the environment names wrongly fails here, when the Project is composed. */
function projectTrace(
  repo: string,
  service: string,
  pool: PgPool,
  dgraph: DgraphClientPort | null,
): TracePort {
  traceBackendFor(process.env);

  return deferredTrace(async () =>
    graphlessTrace(
      service,
      () => pool,
      dgraph,
      await projectLayerOf(pool, repo),
    ),
  );
}

/** The graph client of a deployment with none: any port that reaches for it is refused naming the service. */
function refusingGraph(service: string): DgraphClientPort {
  return {
    newTxn() {
      throw new Error(noGraphMessage(service));
    },
  };
}

/** The trace port context assembly reads its coupling section through, the one the trace routes use for the project's layer: none under `lore` on a deployment with no Dgraph, so the section answers disabled, and under `utopia` or `both` the selected port, with or without Dgraph. */
export function contextTrace(
  service: string,
  pool: () => PgPool,
  layer?: KnowledgeLayerName,
): TracePort | null {
  const dgraph = createDgraphClient(process.env);
  const lore = traceBackendFor(process.env, layer) === "lore";

  return !dgraph && lore ? null : graphlessTrace(service, pool, dgraph, layer);
}

/** The trace port a check that must not answer from an empty store reads, or none when the store whose answers it returns cannot be read: Dgraph under `lore` and under `both`, where Dgraph answers, and Utopia under `utopia`. */
export function answeringTrace(
  service: string,
  pool: () => PgPool,
  layer?: KnowledgeLayerName,
): TracePort | null {
  const dgraph = createDgraphClient(process.env);
  const backend = traceBackendFor(process.env, layer);
  const readable =
    backend === "utopia" ? utopiaReadable(process.env) : Boolean(dgraph);

  return readable ? graphlessTrace(service, pool, dgraph, layer) : null;
}

/** Dgraph's trace port, or the null one naming the service, under the backend the project's layer (else the process environment) selects; the pool is read only when that backend is Utopia's. */
export function graphlessTrace(
  service: string,
  pool: () => PgPool,
  dgraph = createDgraphClient(process.env),
  layer?: KnowledgeLayerName,
): TracePort {
  const lore = dgraph ? new DgraphTrace(dgraph) : new NoGraphTrace(service);

  return selectedTrace(lore, { env: process.env, pool, service, layer });
}
