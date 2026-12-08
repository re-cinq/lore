import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { runCli } from "./cli.js";
import type { RunningFakeLore } from "./fake/fake-server.js";
import { ACME } from "./fake/seed.fixtures.js";
import { LoreClient } from "./lore-client.js";

const running: RunningFakeLore[] = [];

const SEEDS = mkdtempSync(join(tmpdir(), "lore-sdk-cli-"));

function seedFile(content: string): string {
  const file = join(mkdtempSync(join(SEEDS, "seed-")), "seed.json");

  writeFileSync(file, content);

  return file;
}

async function run(...argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const { lore, exitCode } = await runCli(argv, {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });

  running.push(...(lore ? [lore] : []));

  return { lore, exitCode, out, err };
}

const refusalOf = (call: Promise<unknown>) =>
  call.then(
    () => "answered",
    ({ code }: Record<string, unknown>) => code,
  );

const UNUSABLE: Array<[string, string[], RegExp]> = [
  [
    "a seed whose issue has no title",
    [
      "fake",
      "--seed",
      seedFile('{"repos":{"acme/payments":{"issues":[{"number":1}]}}}'),
    ],
    /^lore-sdk: invalid seed at repos\.acme\/payments\.issues\.0\.title: /,
  ],
  [
    "a seed whose issue has no title, with the port http, by the port first",
    [
      "fake",
      "--seed",
      seedFile('{"repos":{"acme/payments":{"issues":[{"number":1}]}}}'),
      "--port",
      "http",
    ],
    /^lore-sdk: --port http is not a port$/,
  ],
  [
    "a seed file that is not JSON",
    ["fake", "--seed", seedFile("{not json")],
    /^lore-sdk: cannot read the seed .*seed\.json: /,
  ],
  [
    "a seed file that does not exist",
    ["fake", "--seed", "/nonexistent/seed.json"],
    /^lore-sdk: cannot read the seed \/nonexistent\/seed\.json: ENOENT/,
  ],
  [
    "the scope owner",
    ["fake", "--scope", "owner"],
    /^lore-sdk: --scope owner is not one of read, write, task, webhook, admin$/,
  ],
  [
    "the port http",
    ["fake", "--port", "http"],
    /^lore-sdk: --port http is not a port$/,
  ],
  [
    "the port 65536",
    ["fake", "--port", "65536"],
    /^lore-sdk: --port 65536 is not a port$/,
  ],
  [
    "no command",
    [],
    /^lore-sdk: usage: lore-sdk fake \[--seed <file>\] \[--port <n>\] \[--scope <scope>\]\.\.\.$/,
  ],
  ["the command serve", ["serve"], /^lore-sdk: usage: lore-sdk fake /],
  [
    "an option it does not have",
    ["fake", "--verbose"],
    /^lore-sdk: Unknown option '--verbose'/,
  ],
];

describe("lore-sdk fake", () => {
  afterAll(() => rmSync(SEEDS, { recursive: true }));

  afterEach(async () => {
    await Promise.all(running.splice(0).map((lore) => lore.close()));
  });

  it("prints where it answers and its token as export lines, like floor studio's FLOOR_ lines", async () => {
    const { exitCode, out, err } = await run("fake");

    expect({ exitCode, out, err }).toEqual({
      exitCode: 0,
      out: [
        expect.stringMatching(
          /^lore-sdk: fake Lore at http:\/\/127\.0\.0\.1:\d+$/,
        ),
        expect.stringMatching(
          /^ {2}export LORE_API_URL=http:\/\/127\.0\.0\.1:\d+$/,
        ),
        expect.stringMatching(/^ {2}export LORE_TOKEN=lore_fake_[0-9a-f]{36}$/),
      ],
      err: [],
    });
  });

  it("starts empty with no seed: no runs, and acme/payments is not found", async () => {
    const { lore } = await run("fake");
    const client = new LoreClient({
      url: lore?.url ?? "",
      token: lore?.token ?? "",
    });

    expect({
      runs: (await client.runs.list()).runs,
      issues: await refusalOf(client.project("acme/payments").issues.list()),
    }).toEqual({ runs: [], issues: "not_found" });
  });

  it("serves the seed file it is given to the address and token it printed", async () => {
    const { out } = await run("fake", "--seed", seedFile(JSON.stringify(ACME)));
    const [url, token] = out.slice(1).map((line) => line.split("=")[1]);
    const { issues } = new LoreClient({ url, token }).project("acme/payments");

    expect((await issues.get(412)).title).toBe("Retry webhooks");
  });

  it("gives the token the scopes named: read alone is refused an episode, read and admin may switch a loop", async () => {
    const reader = await run("fake", "--scope", "read");
    const admin = await run(
      "fake",
      "--seed",
      seedFile(JSON.stringify(ACME)),
      "--scope",
      "read",
      "--scope",
      "admin",
    );
    const client = ({ lore }: typeof reader) =>
      new LoreClient({ url: lore?.url ?? "", token: lore?.token ?? "" });

    expect({
      reader: await refusalOf(client(reader).episodes.write({ content: "x" })),
      admin: await refusalOf(
        client(admin).project("acme/payments").loops.enable("merge"),
      ),
    }).toEqual({ reader: "insufficient_scope", admin: "answered" });
  });

  it("gives the token read and write when no scope is named: it reads runs and writes an episode, and is refused a loop switch", async () => {
    const { lore } = await run(
      "fake",
      "--seed",
      seedFile(JSON.stringify(ACME)),
    );
    const client = new LoreClient({
      url: lore?.url ?? "",
      token: lore?.token ?? "",
    });

    expect({
      write: await refusalOf(client.episodes.write({ content: "x" })),
      read: await refusalOf(client.runs.list()),
      admin: await refusalOf(
        client.project("acme/payments").loops.enable("merge"),
      ),
    }).toEqual({
      write: "answered",
      read: "answered",
      admin: "insufficient_scope",
    });
  });

  it("listens on the port it is given", async () => {
    const probe = await run("fake");
    const port = new URL(probe.lore?.url ?? "").port;

    await probe.lore?.close();
    const { out } = await run("fake", "--port", port);

    expect(out[0]).toBe(`lore-sdk: fake Lore at http://127.0.0.1:${port}`);
  });

  it("starts nothing on a port another fake Lore holds, and says the address is in use", async () => {
    const first = await run("fake");
    const { port } = new URL(first.lore?.url ?? "");
    const { lore, exitCode, err } = await run("fake", "--port", port);

    expect({ lore, exitCode, err }).toEqual({
      lore: null,
      exitCode: 1,
      err: [expect.stringMatching(/^lore-sdk: .*EADDRINUSE/)],
    });
  });

  it.each(UNUSABLE)(
    "starts nothing and says why for %s",
    async (_case, argv, message) => {
      const { lore, exitCode, out, err } = await run(...argv);

      expect({ lore, exitCode, out, err }).toEqual({
        lore: null,
        exitCode: 1,
        out: [],
        err: [expect.stringMatching(message)],
      });
    },
  );
});
