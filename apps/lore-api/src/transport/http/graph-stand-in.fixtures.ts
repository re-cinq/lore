// A local HTTP server standing in for Dgraph in the CI-route acceptance tests: it answers every query with one coverage record of `src/a.ts` and keeps the repository each query asked about.

import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

export interface GraphStandIn {
  url: string;
  /** The `$repo` variable of every query received, in order. */
  reposAsked: string[];
  close: () => Promise<void>;
}

const COVERAGE = {
  covs: [
    {
      file: [{ "File.path": "src/a.ts", "file|ranges": "1-9" }],
      tc: [{ "TestChunk.file_path": "src/a.test.ts" }],
    },
  ],
};

export async function startGraphStandIn(): Promise<GraphStandIn> {
  const reposAsked: string[] = [];
  const server = createServer((request, response) =>
    answerQuery(request, response, reposAsked),
  );

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    reposAsked,
    close: () => closed(server),
  };
}

function answerQuery(
  request: IncomingMessage,
  response: ServerResponse,
  reposAsked: string[],
): void {
  const chunks: Buffer[] = [];

  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    const repo = repoAskedIn(Buffer.concat(chunks).toString("utf-8"));

    if (repo) {
      reposAsked.push(repo);
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({ data: COVERAGE, extensions: { txn: { start_ts: 1 } } }),
    );
  });
}

function repoAskedIn(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { variables?: { $repo?: unknown } };
    const repo = parsed.variables?.$repo;

    return typeof repo === "string" ? repo : null;
  } catch {
    return null;
  }
}

function closed(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}
