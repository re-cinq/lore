// @vitest-environment node
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import RepoSpecDetail from "./repos/[owner]/[repo]/specs/[...path]/page";
import RepoContextFile from "./repos/[owner]/[repo]/context/[...path]/page";
import GlobalContextFile from "./context/[...path]/page";

const ORIGINAL_ENV = { ...process.env };
let server: ReturnType<typeof createServer>;
let apiUrl: string;
let detailsStatus: number;

beforeAll(async () => {
  server = createServer(handleApiRequest);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as { port: number };

  apiUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(() => {
  server.close();
  process.env = { ...ORIGINAL_ENV };
});

beforeEach(() => {
  process.env = { ...ORIGINAL_ENV, LORE_API_URL: apiUrl };
  detailsStatus = 200;
});

describe("Spec and context detail views target the repository default branch on GitHub links", () => {
  it("resolves spec links against develop on the per-repo spec detail page", async () => {
    const element = await RepoSpecDetail({
      params: Promise.resolve({
        owner: "acme",
        repo: "app",
        path: ["specs", "auth", "spec.md"],
      }),
    });
    const html = renderToStaticMarkup(element);

    expect(extractGitHubBlobHrefs(html)).toEqual([
      "https://github.com/acme/app/blob/develop/src/auth.test.ts#L10",
    ]);
  });

  it("resolves View on GitHub and markdown links against develop on the per-repo context detail page", async () => {
    const element = await RepoContextFile({
      params: Promise.resolve({
        owner: "acme",
        repo: "app",
        path: ["docs", "guide.md"],
      }),
    });
    const html = renderToStaticMarkup(element);

    expect(extractGitHubBlobHrefs(html)).toEqual([
      "https://github.com/acme/app/blob/develop/docs/guide.md",
      "https://github.com/acme/app/blob/develop/docs/other.md",
    ]);
  });

  it("resolves View on GitHub and markdown links against develop on the global context detail page", async () => {
    const element = await GlobalContextFile({
      params: Promise.resolve({
        path: ["docs", "guide.md"],
      }),
    });
    const html = renderToStaticMarkup(element);

    expect(extractGitHubBlobHrefs(html)).toEqual([
      "https://github.com/acme/app/blob/develop/docs/guide.md",
      "https://github.com/acme/app/blob/develop/docs/other.md",
    ]);
  });
});

describe("Spec and context detail views when lore-api answers 404 for the repository details", () => {
  beforeEach(() => {
    detailsStatus = 404;
  });

  it("resolves spec links against main on the per-repo spec detail page", async () => {
    const element = await RepoSpecDetail({
      params: Promise.resolve({
        owner: "acme",
        repo: "app",
        path: ["specs", "auth", "spec.md"],
      }),
    });

    expect(extractGitHubBlobHrefs(renderToStaticMarkup(element))).toEqual([
      "https://github.com/acme/app/blob/main/src/auth.test.ts#L10",
    ]);
  });

  it("resolves View on GitHub and markdown links against main on the per-repo context detail page", async () => {
    const element = await RepoContextFile({
      params: Promise.resolve({
        owner: "acme",
        repo: "app",
        path: ["docs", "guide.md"],
      }),
    });

    expect(extractGitHubBlobHrefs(renderToStaticMarkup(element))).toEqual([
      "https://github.com/acme/app/blob/main/docs/guide.md",
      "https://github.com/acme/app/blob/main/docs/other.md",
    ]);
  });

  it("resolves View on GitHub and markdown links against main on the global context detail page", async () => {
    const element = await GlobalContextFile({
      params: Promise.resolve({ path: ["docs", "guide.md"] }),
    });

    expect(extractGitHubBlobHrefs(renderToStaticMarkup(element))).toEqual([
      "https://github.com/acme/app/blob/main/docs/guide.md",
      "https://github.com/acme/app/blob/main/docs/other.md",
    ]);
  });
});

function extractGitHubBlobHrefs(html: string): string[] {
  return [
    ...html.matchAll(/href="(https:\/\/github\.com\/acme\/app\/blob\/[^"]+)"/g),
  ].map((match) => match[1]);
}

function handleApiRequest(req: IncomingMessage, res: ServerResponse): void {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");

  if (url.pathname === "/api/repos/acme/app/github/details") {
    sendJson(res, detailsStatus, {
      description: "Repo with develop default branch",
      default_branch: "develop",
      html_url: "https://github.com/acme/app",
    });

    return;
  }

  if (url.pathname === "/api/repos/acme/app/trace/source") {
    sendJson(res, 200, {
      source: [
        "# Auth",
        "",
        "## Requirements",
        "",
        "- Issues a token. ([validated by token](src/auth.test.ts#L10))",
        "",
      ].join("\n"),
    });

    return;
  }

  if (url.pathname === "/api/repos/acme/app/trace/document") {
    sendJson(res, 200, {
      filePath: "specs/auth/spec.md",
      title: "Auth",
      sections: [],
      statements: [
        {
          ordinal: 1,
          text: "Issues a token.",
          testability: "testable",
          state: "tested",
          violated: false,
          links: [
            {
              kind: "test",
              label: "validated by token",
              path: "src/auth.test.ts",
              line: 10,
            },
          ],
        },
      ],
    });

    return;
  }

  if (url.pathname === "/api/chunks/by-path") {
    sendJson(res, 200, {
      chunks: [
        {
          id: "chunk-1",
          repo: "acme/app",
          file_path: "docs/guide.md",
          content: "See [other](docs/other.md).",
          content_type: "doc",
          metadata: { heading: "Guide", chunk_index: 0 },
          ingested_at: "2026-11-28T00:00:00.000Z",
        },
      ],
    });

    return;
  }

  sendJson(res, 404, { error: "not found" });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}
