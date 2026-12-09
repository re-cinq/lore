import { afterEach, describe, expect, it } from "vitest";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  loreApiTarget,
  postBackfill,
  postOnboardingValidate,
  postOnboardingWebhook,
  postPackSync,
  postRepoPackCheck,
  postRepoPackSync,
  postUtopiaCommits,
  postUtopiaReleases,
  postUtopiaTracker,
} from "./lore-api-client.js";

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise((resolve) => server.close(resolve).closeAllConnections()),
      ),
  );
});

interface Seen {
  method?: string;
  url?: string;
  authorization?: string;
  body?: string;
}

async function loreApi(
  answer: (res: ServerResponse) => void,
): Promise<{ baseUrl: string; seen: Seen }> {
  const seen: Seen = {};
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];

    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      Object.assign(seen, {
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      answer(res);
    });
  });

  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
  };
}

describe("postBackfill", () => {
  it("posts re-cinq/lore's backfill with the station token and answers lore-api's 409 status and body whole", async () => {
    const { baseUrl, seen } = await loreApi((res) =>
      res.writeHead(409).end('{"code":"utopia_not_set_up"}'),
    );

    expect(
      await postBackfill(
        { baseUrl, token: "tok-1", timeoutMs: 5_000 },
        "re-cinq/lore",
      ),
    ).toEqual({ status: 409, body: '{"code":"utopia_not_set_up"}' });
    expect(seen).toEqual({
      method: "POST",
      url: "/api/repos/re-cinq/lore/utopia/backfill",
      authorization: "Bearer tok-1",
      body: "",
    });
  });

  it("posts re-cinq/lore's commit walk for main as a JSON body with the station token and answers the 200 whole", async () => {
    const { baseUrl, seen } = await loreApi((res) =>
      res.writeHead(200).end('{"commits":0}'),
    );

    expect(
      await postUtopiaCommits(
        { baseUrl, token: "tok-1", timeoutMs: 5_000 },
        "re-cinq/lore",
        "main",
      ),
    ).toEqual({ status: 200, body: '{"commits":0}' });
    expect(seen).toEqual({
      method: "POST",
      url: "/api/repos/re-cinq/lore/utopia/commits",
      authorization: "Bearer tok-1",
      body: '{"branch":"main"}',
    });
  });

  it("posts re-cinq/lore's tracker walk with the station token and no body, and answers the 200 whole", async () => {
    const { baseUrl, seen } = await loreApi((res) =>
      res.writeHead(200).end('{"entries":0}'),
    );

    expect(
      await postUtopiaTracker(
        { baseUrl, token: "tok-1", timeoutMs: 5_000 },
        "re-cinq/lore",
      ),
    ).toEqual({ status: 200, body: '{"entries":0}' });
    expect(seen).toEqual({
      method: "POST",
      url: "/api/repos/re-cinq/lore/utopia/tracker",
      authorization: "Bearer tok-1",
      body: "",
    });
  });

  it("posts re-cinq/lore's release push with the station token and no body, and answers the 200 whole", async () => {
    const { baseUrl, seen } = await loreApi((res) =>
      res.writeHead(200).end('{"tags":0}'),
    );

    expect(
      await postUtopiaReleases(
        { baseUrl, token: "tok-1", timeoutMs: 5_000 },
        "re-cinq/lore",
      ),
    ).toEqual({ status: 200, body: '{"tags":0}' });
    expect(seen).toEqual({
      method: "POST",
      url: "/api/repos/re-cinq/lore/utopia/releases",
      authorization: "Bearer tok-1",
      body: "",
    });
  });

  it("asks for the onboarding webhook of the row acme/app with no body, and names acme/renamed-app as github_repo when GitHub gives the repository that name now", async () => {
    const same = await loreApi((res) => res.writeHead(200).end("{}"));
    const renamed = await loreApi((res) => res.writeHead(200).end("{}"));

    await postOnboardingWebhook(
      { baseUrl: same.baseUrl, token: "tok-1", timeoutMs: 5_000 },
      "acme/app",
    );
    await postOnboardingWebhook(
      { baseUrl: renamed.baseUrl, token: "tok-1", timeoutMs: 5_000 },
      "acme/app",
      "acme/renamed-app",
    );

    expect(
      [same.seen, renamed.seen].map(({ url, body }) => [url, body]),
    ).toEqual([
      ["/api/repos/acme/app/onboarding/webhook", ""],
      [
        "/api/repos/acme/app/onboarding/webhook",
        '{"github_repo":"acme/renamed-app"}',
      ],
    ]);
  });

  it("asks for the onboarding check of the row acme/app, naming acme/renamed-app as github_repo only when GitHub gives the repository that name now", async () => {
    const same = await loreApi((res) => res.writeHead(200).end("{}"));
    const renamed = await loreApi((res) => res.writeHead(200).end("{}"));
    const ingest = { started: ["lore-ingest.yml"], gaps: [] };

    await postOnboardingValidate(
      { baseUrl: same.baseUrl, token: "tok-1", timeoutMs: 5_000 },
      "acme/app",
      { ingest },
    );
    await postOnboardingValidate(
      { baseUrl: renamed.baseUrl, token: "tok-1", timeoutMs: 5_000 },
      "acme/app",
      { ingest, githubRepo: "acme/renamed-app" },
    );

    expect(
      [same.seen, renamed.seen].map(({ url, body }) => [url, body]),
    ).toEqual([
      [
        "/api/repos/acme/app/onboarding/validate",
        '{"ingest":{"started":["lore-ingest.yml"],"gaps":[]}}',
      ],
      [
        "/api/repos/acme/app/onboarding/validate",
        '{"ingest":{"started":["lore-ingest.yml"],"gaps":[]},"github_repo":"acme/renamed-app"}',
      ],
    ]);
  });

  it("posts the pack sync with the station token and no body", async () => {
    const { baseUrl, seen } = await loreApi((res) =>
      res.writeHead(200).end('{"status":"unconfigured"}'),
    );

    expect(
      await postPackSync({ baseUrl, token: "tok-1", timeoutMs: 5_000 }),
    ).toEqual({ status: 200, body: '{"status":"unconfigured"}' });
    expect(seen).toEqual({
      method: "POST",
      url: "/api/pack/sync",
      authorization: "Bearer tok-1",
      body: "",
    });
  });

  it("posts pull request 7 of acme/widgets to its pack check with the station token", async () => {
    const { baseUrl, seen } = await loreApi((res) => {
      res.writeHead(200).end('{"status":"passed","refused":[]}');
    });

    expect(
      await postRepoPackCheck(
        { baseUrl, token: "tok-1", timeoutMs: 5_000 },
        "acme/widgets",
        7,
      ),
    ).toEqual({ status: 200, body: '{"status":"passed","refused":[]}' });
    expect(seen).toEqual({
      method: "POST",
      url: "/api/repos/acme/widgets/pack/check",
      authorization: "Bearer tok-1",
      body: '{"pull_number":7}',
    });
  });

  it("posts the pack sync of acme/widgets with the station token and no body", async () => {
    const { baseUrl, seen } = await loreApi((res) => {
      res.writeHead(200).end('{"status":"unchanged","commit":"9a7b72d"}');
    });

    expect(
      await postRepoPackSync(
        { baseUrl, token: "tok-1", timeoutMs: 5_000 },
        "acme/widgets",
      ),
    ).toEqual({
      status: 200,
      body: '{"status":"unchanged","commit":"9a7b72d"}',
    });
    expect(seen).toEqual({
      method: "POST",
      url: "/api/repos/acme/widgets/pack/sync",
      authorization: "Bearer tok-1",
      body: "",
    });
  });

  it("reads lore-api's address and the station token from the environment, the ingest token failing that, and nothing without LORE_API_URL", () => {
    expect([
      loreApiTarget({ LORE_API_URL: "http://api", LORE_STATION_TOKEN: "st" }),
      loreApiTarget({ LORE_API_URL: "http://api", LORE_INGEST_TOKEN: "in" }),
      loreApiTarget({}),
    ]).toEqual([
      { baseUrl: "http://api", token: "st", timeoutMs: 1_800_000 },
      { baseUrl: "http://api", token: "in", timeoutMs: 1_800_000 },
      null,
    ]);
  });

  it("rejects with no answer within 50ms when lore-api holds the call past the timeout", async () => {
    const { baseUrl } = await loreApi(() => undefined);

    await expect(
      postBackfill({ baseUrl, timeoutMs: 50 }, "re-cinq/lore"),
    ).rejects.toThrow(new Error("no answer within 50ms"));
  });
});
