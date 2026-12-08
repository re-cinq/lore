// The fake Lore over HTTP on 127.0.0.1 (specs/lore-sdk FR-022): what `lore-sdk fake` starts. Each start mints its own token.

import { randomBytes } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  createFakeLore,
  type FakeAnswer,
  type FakeLore,
  type Scope,
} from "./fake-lore.js";
import type { Seed } from "./seed.js";

export interface FakeServerOptions {
  seed?: Seed;
  /** The port to listen on; any free one when not named. */
  port?: number;
  scopes?: readonly Scope[];
}

export interface RunningFakeLore {
  url: string;
  token: string;
  close: () => Promise<void>;
}

const BAD_JSON: FakeAnswer = {
  status: 400,
  body: { error: "the request body is not JSON" },
};

export async function startFakeLore({
  seed = {},
  port = 0,
  scopes,
}: FakeServerOptions = {}): Promise<RunningFakeLore> {
  const token = `lore_fake_${randomBytes(18).toString("hex")}`;
  const lore = createFakeLore(seed, { token, scopes });
  const server = createServer((request, response) => {
    respond(lore, request, response).catch(() => response.destroy());
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(port, "127.0.0.1", resolve);
  });

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    token,
    close: () => closed(server),
  };
}

function closed(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

async function respond(
  lore: FakeLore,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const { status, body } = answerTo(lore, request, await textOf(request));

  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function answerTo(lore: FakeLore, request: IncomingMessage, text: string) {
  const body = jsonOf(text);

  return body === BAD_JSON
    ? BAD_JSON
    : lore.answer({
        method: request.method ?? "GET",
        url: request.url ?? "/",
        authorization: request.headers.authorization,
        body,
      });
}

function jsonOf(text: string): unknown {
  if (text === "") {
    return undefined;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return BAD_JSON;
  }
}

async function textOf(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }

  return Buffer.concat(chunks).toString("utf8");
}
