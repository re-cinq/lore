#!/usr/bin/env node
// Compares a sample of specs between Dgraph (lore-api's `/trace/document`) and Utopia (the graph reads), from a laptop: `npx tsx libs/shared/src/work/utopia/trace-compare/compare-cli.ts --repo re-cinq/lore --kb <kb id> [--source <test-coverage source id>] --spec specs/x/spec.md [--spec …] [--out report.json] [--probe-lag]`, with UTOPIA_API_URL, UTOPIA_TOKEN, LORE_API_URL and a read-scoped LORE_INGEST_TOKEN set; with LORE_DB_HOST and the other LORE_DB_* settings the repo's test-coverage source is read from Lore's record, and a `--source` given must be that one.

import { writeFileSync } from "node:fs";
import { setTimeout as sleepFor } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { TraceDocument } from "../../../domain/spec-trace/assemble-trace-document.js";
import { enforceTrue } from "../../../lib/enforce.js";
import { utopiaClientFrom } from "../../../outbound/utopia/utopia-client.js";
import {
  utopiaGraphReadsFrom,
  type UtopiaGraphReads,
} from "../../../outbound/utopia/utopia-graph-reads.js";
import { utopiaReadsFrom } from "../../../outbound/utopia/utopia-reads.js";
import { initPool } from "../../../outbound/db/pg-pool.js";
import { PgMirroredDocRecords } from "../../../outbound/project/trace/mirrored-docs-pg.js";
import {
  compareReport,
  compareSpecs,
  statementsSourceOf,
  type CompareDeps,
  type StatementsSource,
} from "./compare-run.js";
import { probeLag, type LagMeasure, type LagProbeDeps } from "./lag-probe.js";

const LORE_API_TIMEOUT_MS = 60_000;

const LAG_POLL_MS = 15_000;

const args = parseArgs({
  options: {
    repo: { type: "string" },
    kb: { type: "string" },
    source: { type: "string" },
    spec: { type: "string", multiple: true, default: [] },
    out: { type: "string" },
    "probe-lag": { type: "boolean", default: false },
    "lag-timeout-min": { type: "string", default: "60" },
  },
}).values;

async function main(): Promise<void> {
  const { repo, kb } = args;
  const reads = utopiaGraphReadsFrom(process.env);

  enforceTrue(
    repo && kb && args.spec.length,
    Error,
    "pass --repo, --kb and at least one --spec",
  );
  enforceTrue(reads, Error, "set UTOPIA_API_URL and UTOPIA_TOKEN");
  const source = await statementsSource(repo, kb);
  const run = { repo, kbId: kb, ...source, specs: args.spec };
  const result = await compareSpecs(compareDeps(repo, reads), run);
  const lag = args["probe-lag"] ? await measuredLag(reads, kb) : null;

  if (args.out) {
    writeFileSync(args.out, `${JSON.stringify({ ...result, lag }, null, 2)}\n`);
  }
  console.log(compareReport(result, lag));
}

/** The repo's test-coverage source from Lore's record when LORE_DB_HOST names a database, else `--source`. */
async function statementsSource(
  repo: string,
  kbId: string,
): Promise<StatementsSource> {
  if (!process.env.LORE_DB_HOST) {
    return statementsSourceOf(kbId, args.source);
  }
  const pool = initPool();

  try {
    const source = await new PgMirroredDocRecords(pool).coverageSource(repo);

    return statementsSourceOf(kbId, args.source, { source });
  } finally {
    await pool.end();
  }
}

/** The graph reads and the read of a pushed item by its id, which the same URL and token answer, beside Dgraph's documents. */
function compareDeps(repo: string, reads: UtopiaGraphReads): CompareDeps {
  const itemReads = utopiaReadsFrom(process.env);

  enforceTrue(itemReads, Error, "set UTOPIA_API_URL and UTOPIA_TOKEN");

  return {
    reads: { ...reads, documentByExternalId: itemReads.documentByExternalId },
    dgraphDocument: (path) => traceDocument(repo, path),
  };
}

async function traceDocument(
  repo: string,
  path: string,
): Promise<TraceDocument | null> {
  const apiUrl = (process.env.LORE_API_URL ?? "").replace(/\/+$/, "");
  const token = process.env.LORE_INGEST_TOKEN;

  enforceTrue(apiUrl && token, Error, "set LORE_API_URL and LORE_INGEST_TOKEN");
  const response = await fetch(
    `${apiUrl}/api/repos/${repo}/trace/document?path=${encodeURIComponent(path)}`,
    {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(LORE_API_TIMEOUT_MS),
    },
  );

  if (response.status === 404) {
    return null;
  }
  enforceTrue(response.ok, Error, `lore-api answered ${response.status}`);

  return (await response.json()) as TraceDocument;
}

function measuredLag(
  reads: UtopiaGraphReads,
  kbId: string,
): Promise<LagMeasure> {
  return probeLag(probeDeps(reads), {
    kbId,
    stamp: new Date().toISOString().replace(/[-:.]/g, ""),
    pollMs: LAG_POLL_MS,
    timeoutMs: Number(args["lag-timeout-min"]) * 60_000,
  });
}

/** A Ctrl-C while the probe waits ends the wait, so the probe source is still removed; a second one exits at once. */
function probeDeps(reads: UtopiaGraphReads): LagProbeDeps {
  const client = utopiaClientFrom(process.env);
  const interrupted = new AbortController();

  process.once("SIGINT", () => interrupted.abort());

  return {
    session: client.withCredential(process.env.UTOPIA_TOKEN ?? ""),
    push: (source, pushed) => client.pushStatements(source, pushed),
    reads,
    now: () => Date.now(),
    sleep: (ms) => sleepFor(ms, undefined, { signal: interrupted.signal }),
  };
}

await main();
