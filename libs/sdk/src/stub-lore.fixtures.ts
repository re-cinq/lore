// A local HTTP server standing in for lore-api in tests: it records each request it gets and answers with what the test hands it.

import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

export interface Received {
  method: string;
  url: string;
  authorization: string | undefined;
  body: unknown;
}

export interface StubAnswer {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** A body sent as it is, not as JSON. */
  raw?: string;
  /** Never answer, so the client's timeout is what ends the call. */
  hangs?: boolean;
  /** Send the status and the first bytes of the body, then nothing more. */
  stalls?: boolean;
}

export interface StubLore {
  url: string;
  received: Received[];
  answer: (next: StubAnswer) => void;
  close: () => Promise<void>;
}

export async function startStubLore(): Promise<StubLore> {
  const received: Received[] = [];
  let next: StubAnswer = { status: 200, body: {} };
  const server = createServer((request, response) => {
    void readRequest(request).then((one) => {
      received.push(one);
      reply(response, next);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    received,
    answer: (answer) => {
      next = answer;
    },
    close: () => closed(server),
  };
}

async function readRequest(request: IncomingMessage): Promise<Received> {
  let text = "";

  for await (const chunk of request) {
    text += String(chunk);
  }

  return {
    method: request.method ?? "",
    url: request.url ?? "",
    authorization: request.headers.authorization,
    body: text === "" ? undefined : (JSON.parse(text) as unknown),
  };
}

function reply(response: ServerResponse, answer: StubAnswer): void {
  if (answer.hangs) {
    return;
  }
  response.writeHead(answer.status, {
    "content-type": "application/json",
    ...answer.headers,
  });

  if (answer.stalls) {
    response.write("{");

    return;
  }
  response.end(
    answer.raw ??
      (answer.body === undefined ? "" : JSON.stringify(answer.body)),
  );
}

function closed(server: Server): Promise<void> {
  server.closeAllConnections();

  return new Promise((resolve) => server.close(() => resolve()));
}
