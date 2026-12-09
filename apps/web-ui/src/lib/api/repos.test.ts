// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("server-only", () => ({}));

const {
  getRepo,
  listRepos,
  listAllRepos,
  listAvailableRepos,
  onboardRepo,
  getOrgSettings,
  putOrgSettings,
  putRepoSettings,
  moveMirror,
  requestWorkflowUpdate,
  getWorkflowUpdateStatus,
} = await import("./repos");

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.LORE_API_URL = "http://api:3000";
  fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({})));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const url = () => fetchMock.mock.calls[0][0];

describe("getRepo", () => {
  it("reads the record for an owner/name pair", async () => {
    await getRepo("re-cinq/lore");

    expect(url()).toEqual("http://api:3000/api/repos/re-cinq/lore");
  });

  it("returns the record on 200", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ full_name: "re-cinq/lore", team: "platform" }),
      ),
    );

    expect(await getRepo("re-cinq/lore")).toEqual({
      status: "ok",
      data: { full_name: "re-cinq/lore", team: "platform" },
    });
  });

  it("reports a missing repo as a 404 result rather than throwing", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "Repo not found" }), {
        status: 404,
      }),
    );

    expect(await getRepo("re-cinq/gone")).toMatchObject({
      status: "error",
      message: "Repo not found",
      code: 404,
    });
  });
});

describe("listRepos", () => {
  it("reads the onboarded repo list", async () => {
    await listRepos();

    expect(url()).toEqual("http://api:3000/api/repos");
  });

  it("returns the repos array on 200", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ repos: [{ full_name: "re-cinq/lore" }], total: 1 }),
      ),
    );

    const result = await listRepos();

    expect(result).toMatchObject({
      status: "ok",
      data: { repos: [{ full_name: "re-cinq/lore" }] },
    });
  });
});

describe("repo writes and org settings", () => {
  it("posts the repo (and only a true reonboard flag) to /api/onboard", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true })));

    await onboardRepo("re-cinq/lore");
    await onboardRepo("re-cinq/lore", { reonboard: true });

    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({
      repo: "re-cinq/lore",
    });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toEqual({
      repo: "re-cinq/lore",
      reonboard: true,
    });
  });

  it("reads org settings from /api/settings", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ settings: [], repo_count: 0 })),
    );

    await getOrgSettings();

    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/settings");
  });

  it("PUTs org settings entries by key", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true })));

    await putOrgSettings([{ key: "org_name", value: "re-cinq" }]);

    expect(fetchMock.mock.calls[0][1].method).toEqual("PUT");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({
      entries: [{ key: "org_name", value: "re-cinq" }],
    });
  });

  it("PUTs the general repo-settings patch to the repo's settings path", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true })));

    await putRepoSettings("re-cinq/lore", { team: "platform" });

    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "/api/repos/re-cinq/lore/settings",
    );
    expect(fetchMock.mock.calls[0][1].method).toEqual("PUT");
  });
});

describe("listAllRepos", () => {
  const page = (repos: string[], total: number) =>
    new Response(
      JSON.stringify({
        repos: repos.map((full_name) => ({ full_name })),
        total,
      }),
    );

  it("asks for a second page when the first does not hold every repo", async () => {
    fetchMock
      .mockResolvedValueOnce(page(["a/1", "a/2"], 3))
      .mockResolvedValueOnce(page(["a/3"], 3));

    const result = await listAllRepos();

    expect(fetchMock.mock.calls.map((c) => new URL(c[0]).search)).toEqual([
      "?limit=100&offset=0",
      "?limit=100&offset=2",
    ]);
    expect(result).toEqual({
      status: "ok",
      data: {
        repos: [
          { full_name: "a/1" },
          { full_name: "a/2" },
          { full_name: "a/3" },
        ],
        total: 3,
      },
    });
  });

  it("stops after one call when that page holds them all", async () => {
    fetchMock.mockResolvedValueOnce(page(["a/1"], 1));

    await listAllRepos();

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stops rather than looping when a page comes back empty", async () => {
    fetchMock.mockResolvedValue(page([], 500));

    const result = await listAllRepos();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ status: "ok", data: { repos: [], total: 500 } });
  });

  it("returns the failure instead of a short list when a later page fails", async () => {
    fetchMock
      .mockResolvedValueOnce(page(["a/1", "a/2"], 3))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "upstream down" }), {
          status: 503,
        }),
      );

    expect(await listAllRepos()).toMatchObject({
      status: "error",
      code: 503,
    });
  });
});

describe("listAvailableRepos", () => {
  it("calls /api/repos/available and returns the array", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify([{ full_name: "some/not-onboarded" }])),
    );

    const result = await listAvailableRepos();

    expect(url()).toEqual("http://api:3000/api/repos/available");
    expect(result).toEqual({
      status: "ok",
      data: [{ full_name: "some/not-onboarded" }],
    });
  });
});

describe("moveMirror", () => {
  it("posts {dry_run: true} to /api/repos/acme/private/mirror/move", async () => {
    await moveMirror("acme/private", { dry_run: true });

    const [requestUrl, init] = fetchMock.mock.calls[0];

    expect({
      url: String(requestUrl),
      method: init.method,
      body: JSON.parse(init.body),
    }).toEqual({
      url: "http://api:3000/api/repos/acme/private/mirror/move",
      method: "POST",
      body: { dry_run: true },
    });
  });
});

describe("requestWorkflowUpdate", () => {
  it("posts to /api/repos/acme/app/workflow-update with no body", async () => {
    await requestWorkflowUpdate("acme/app");

    const [requestUrl, init] = fetchMock.mock.calls[0];

    expect({
      url: String(requestUrl),
      method: init.method,
      body: init.body,
    }).toEqual({
      url: "http://api:3000/api/repos/acme/app/workflow-update",
      method: "POST",
      body: undefined,
    });
  });
});

describe("getWorkflowUpdateStatus", () => {
  it("reads /api/repos/acme/app/workflow-update with a GET", async () => {
    await getWorkflowUpdateStatus("acme/app");

    const [requestUrl, init] = fetchMock.mock.calls[0];

    expect({
      url: String(requestUrl),
      method: init.method ?? "GET",
    }).toEqual({
      url: "http://api:3000/api/repos/acme/app/workflow-update",
      method: "GET",
    });
  });
});
