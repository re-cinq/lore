import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

const STUDIO_BIN = fileURLToPath(
  new URL("../../../../node_modules/.bin/floor-studio", import.meta.url),
);
const STATION_FILE = fileURLToPath(new URL("my-station.ts", import.meta.url));

/** Where floor studio listens: the page's address its command prints, and the floor's in the `floor.env` it names. */
export interface Studio {
  socket: string;
  token: string;
  env: { FLOOR_API_URL: string; FLOOR_SERVICE_TOKEN: string };
  stop(): Promise<void>;
}

/** Starts `floor-studio <pack> --no-open`, the command a station author runs, with no browser. */
export async function startStudio(pack: string): Promise<Studio> {
  const child = spawn(process.execPath, [STUDIO_BIN, pack, "--no-open"]);
  const printed = await printedUntil(
    child,
    /floor for your own stations: \S+\n/,
  );
  const page = new URLSearchParams(valueOf(printed, /floor-studio: \S+#(\S+)/));

  return {
    socket: page.get("socket") ?? "",
    token: page.get("token") ?? "",
    env: floorEnvNamedIn(printed),
    stop: () => stopped(child),
  };
}

/** The floor's address and token, read from the `floor.env` the studio names in what it printed. */
function floorEnvNamedIn(printed: string): Studio["env"] {
  const floorEnv = readFileSync(
    valueOf(printed, /floor for your own stations: (\S+)/),
    "utf8",
  );

  return {
    FLOOR_API_URL: valueOf(floorEnv, /FLOOR_API_URL=(\S+)/),
    FLOOR_SERVICE_TOKEN: valueOf(floorEnv, /FLOOR_SERVICE_TOKEN=(\S+)/),
  };
}

/** What `child` printed once `last` matches it; its exit before that is a failure to start, told in its own words. */
function printedUntil(child: ChildProcess, last: RegExp): Promise<string> {
  return new Promise((resolve, reject) => {
    let printed = "";
    const read = (chunk: Buffer) => {
      printed += chunk.toString();

      if (last.test(printed)) {
        resolve(printed);
      }
    };

    child.stdout?.on("data", read);
    child.stderr?.on("data", read);
    child.once("exit", () => reject(new Error(printed.trim())));
  });
}

function valueOf(printed: string, pattern: RegExp): string {
  return pattern.exec(printed)?.[1] ?? "";
}

/** Runs the guide's station file as its own process, the way `node my-station.ts` does. */
export function startStation(env: Record<string, string>): {
  stop(): Promise<void>;
} {
  const child = spawn(process.execPath, [STATION_FILE], {
    env: { ...process.env, ...env },
    stdio: "inherit",
  });

  return { stop: () => stopped(child) };
}

async function stopped(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  child.kill();
  await once(child, "exit");
}

export interface TestStart {
  line: string;
  workspace: string;
  entered: Record<string, string>;
}

/** A test run as the studio's `test.changed` frames tell it; only what the example reads. */
export interface TestRun {
  status: "running" | "waiting" | "settled" | "stopped";
  ending?: { outcome: string; reason?: string };
  visits: Array<{
    answeredBy?: { worker?: string };
    report: {
      outcome: string;
      error?: string;
      produced?: Record<string, string>;
    } | null;
    dispatch?: { tag: string };
  }>;
}

interface Frame {
  type: string;
  reason?: string;
  state?: TestRun;
}

/** Starts a test run of `start.line` over the studio's socket and answers its state once it settled; rejects, saying what it waited for, after `timeoutMs`. */
export function settledRun(
  studio: Studio,
  start: TestStart,
  timeoutMs: number,
): Promise<TestRun> {
  const socket = new WebSocket(`${studio.socket}/?token=${studio.token}`);
  const request = {
    id: "start",
    type: "test.start",
    permission: "acceptEdits",
  };

  socket.addEventListener("open", () =>
    socket.send(JSON.stringify({ ...request, ...start })),
  );

  return settledOn(socket, timeoutMs).finally(() => socket.close());
}

function settledOn(socket: WebSocket, timeoutMs: number): Promise<TestRun> {
  let last: TestRun | undefined;

  return new Promise<TestRun>((resolve, reject) => {
    const fail = (why: string) => reject(new Error(why));
    const timer = setTimeout(() => fail(whyNotSettled(last)), timeoutMs);

    socket.addEventListener("close", () => {
      clearTimeout(timer);
      fail("the line did not settle: floor studio closed the socket");
    });
    socket.addEventListener("message", (message) => {
      const frame = JSON.parse(String(message.data)) as Frame;

      last = frame.state ?? last;
      endOf(frame, last)
        ?.finally(() => clearTimeout(timer))
        .then(resolve, reject);
    });
  });
}

/** How the wait ends on this frame: the studio's refusal, the settled run, or not yet (null). */
function endOf(
  frame: Frame,
  run: TestRun | undefined,
): Promise<TestRun> | null {
  if (frame.type === "refused") {
    return Promise.reject(new Error(`floor studio refused: ${frame.reason}`));
  }

  return run?.status === "settled" ? Promise.resolve(run) : null;
}

/** Why a run is not settled: the visit no worker reported, by the tag a worker claims it with, or no run at all. */
function whyNotSettled(run: TestRun | undefined): string {
  const waiting = run?.visits.find(({ report }) => report === null);

  return waiting
    ? `the line did not settle: no worker reported the visit tagged ${waiting.dispatch?.tag}`
    : "the line did not settle: the test run did not start";
}

/** A report a station posted to the floor, as it left the station. */
export interface PostedReport {
  outcome: string;
  error?: string;
}

/** Stands between a station and the studio's floor and keeps every report the station posts, as it left the station. */
export async function reportsTo(floorUrl: string): Promise<{
  url: string;
  reports: PostedReport[];
  stop(): Promise<void>;
}> {
  const reports: PostedReport[] = [];
  const server = createServer((request, response) => {
    void forwarded(floorUrl, request, response, reports);
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    reports,
    stop: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function forwarded(
  floorUrl: string,
  request: IncomingMessage,
  response: ServerResponse,
  reports: PostedReport[],
): Promise<void> {
  const body = await bodyOf(request);
  const report = reportedIn(request, body);

  if (report) {
    reports.push(report);
  }
  const answer = await fetch(new URL(request.url ?? "/", floorUrl), {
    method: request.method,
    headers: request.headers as Record<string, string>,
    body: body.length > 0 ? body : undefined,
    signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
  });

  response.writeHead(answer.status, Object.fromEntries(answer.headers));
  response.end(Buffer.from(await answer.arrayBuffer()));
}

const FORWARD_TIMEOUT_MS = 30_000;

async function bodyOf(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }

  return Buffer.concat(chunks);
}

function reportedIn(
  request: IncomingMessage,
  body: Buffer,
): PostedReport | undefined {
  if (request.method !== "POST" || request.url !== "/events") {
    return undefined;
  }
  const event = JSON.parse(body.toString()) as {
    name: string;
    payload: { report: PostedReport };
  };

  return event.name === "station_run.reported"
    ? event.payload.report
    : undefined;
}
