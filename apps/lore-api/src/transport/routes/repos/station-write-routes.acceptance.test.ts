import Hapi from "@hapi/hapi";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import {
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { recordedPlanFloor } from "@re-cinq/lore-shared/floor/recorded-plan-floor.js";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { ensureBranch } from "@re-cinq/lore-shared/project/repo/ensure-branch.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { projectFor } from "../../../outbound/project-boot.js";
import {
  startOnboardingOnFloor,
  type OnboardOnFloorDeps,
} from "../../../work/repo/onboard-on-floor.js";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { commitRoute, createBranchRoute } from "./station-write-routes.js";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

const INGEST_WORKFLOW_PATH = ".github/workflows/lore-ingest.yml";

const ONBOARDING = {
  repo: "acme/app",
  taskId: "1234abcd-0000-4000-8000-000000000000",
  ticket: "# Onboard acme/app",
  startedBy: "person:1",
};

interface RecordedGithubWrite {
  method: string;
  pathname: string;
  body: Record<string, unknown> | null;
}

describe("POST /api/repos/{owner}/{repo}/branches and onboarding branch creation (FR-2.2)", () => {
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.GITHUB_TOKEN = "ghs_test_token";
  });

  afterEach(() => {
    setPool(null as never);
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };
  });

  it("creates the onboarding task branch off the repository's real default branch trunk before starting the run and committing to it", async () => {
    const scene = installGithubRefs(
      { main: "sha-main", trunk: "sha-trunk" },
      "trunk",
    );
    const server = stationWriteServer();

    await startOnboardingOnFloor(onboardingDeps(scene), ONBOARDING);
    const commit = await commitIngestWorkflow(server, scene.startedBranch());

    expect({
      commitStatus: commit.statusCode,
      events: scene.events,
    }).toEqual({
      commitStatus: 200,
      events: [
        {
          method: "POST",
          pathname: "/repos/acme/app/git/refs",
          body: {
            ref: "refs/heads/lore/onboard/1234abcd",
            sha: "sha-trunk",
          },
        },
        {
          method: "POST",
          pathname: "/assembly-lines/onboard/start",
          body: { repo: "github.com/acme/app@lore/onboard/1234abcd" },
        },
        {
          method: "PUT",
          pathname:
            "/repos/acme/app/contents/.github/workflows/lore-ingest.yml",
          body: { branch: "lore/onboard/1234abcd" },
        },
      ],
    });
  });

  it("keeps an existing onboarding task branch untouched instead of recreating it before starting the run and committing to it", async () => {
    const scene = installGithubRefs(
      {
        main: "sha-main",
        trunk: "sha-trunk",
        "lore/onboard/1234abcd": "sha-existing",
      },
      "trunk",
    );
    const server = stationWriteServer();

    await startOnboardingOnFloor(onboardingDeps(scene), ONBOARDING);
    const headBeforeCommit = scene.refs.get("lore/onboard/1234abcd");
    const commit = await commitIngestWorkflow(server, scene.startedBranch());

    expect({
      headBeforeCommit,
      commitStatus: commit.statusCode,
      events: scene.events,
    }).toEqual({
      headBeforeCommit: "sha-existing",
      commitStatus: 200,
      events: [
        {
          method: "POST",
          pathname: "/assembly-lines/onboard/start",
          body: { repo: "github.com/acme/app@lore/onboard/1234abcd" },
        },
        {
          method: "PUT",
          pathname:
            "/repos/acme/app/contents/.github/workflows/lore-ingest.yml",
          body: { branch: "lore/onboard/1234abcd" },
        },
      ],
    });
  });

  it("discovers the repository's real default branch trunk when POST /branches omits base and the branch is absent", async () => {
    const github = installGithubRefs(
      { main: "sha-main", trunk: "sha-trunk" },
      "trunk",
    );
    const server = stationWriteServer();

    const response = await server.inject({
      method: "POST",
      url: "/api/repos/acme/app/branches",
      headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
      payload: { branch: "lore/onboard/1234abcd" },
    });

    expect({
      status: response.statusCode,
      body: JSON.parse(response.payload),
      branchHead: github.refs.get("lore/onboard/1234abcd"),
      writes: github.writes,
    }).toEqual({
      status: 200,
      body: { ok: true },
      branchHead: "sha-trunk",
      writes: [
        {
          method: "POST",
          pathname: "/repos/acme/app/git/refs",
          body: {
            ref: "refs/heads/lore/onboard/1234abcd",
            sha: "sha-trunk",
          },
        },
      ],
    });
  });

  it("cuts the branch from the given base and answers ok when the branch is absent", async () => {
    const github = installGithubRefs({ develop: "sha-develop" });
    const server = stationWriteServer();

    const response = await server.inject({
      method: "POST",
      url: "/api/repos/acme/app/branches",
      headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
      payload: { branch: "lore/onboard/1234abcd", base: "develop" },
    });

    expect({
      status: response.statusCode,
      body: JSON.parse(response.payload),
      branchHead: github.refs.get("lore/onboard/1234abcd"),
      writes: github.writes,
    }).toEqual({
      status: 200,
      body: { ok: true },
      branchHead: "sha-develop",
      writes: [
        {
          method: "POST",
          pathname: "/repos/acme/app/git/refs",
          body: {
            ref: "refs/heads/lore/onboard/1234abcd",
            sha: "sha-develop",
          },
        },
      ],
    });
  });

  it("keeps an existing branch untouched and answers ok when the branch already exists", async () => {
    const github = installGithubRefs({
      develop: "sha-develop",
      "lore/onboard/1234abcd": "sha-existing",
    });
    const server = stationWriteServer();

    const response = await server.inject({
      method: "POST",
      url: "/api/repos/acme/app/branches",
      headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
      payload: { branch: "lore/onboard/1234abcd", base: "develop" },
    });

    const deletes = github.writes.filter((write) => write.method === "DELETE");

    expect({
      status: response.statusCode,
      body: JSON.parse(response.payload),
      branchHead: github.refs.get("lore/onboard/1234abcd"),
      deletes,
    }).toEqual({
      status: 200,
      body: { ok: true },
      branchHead: "sha-existing",
      deletes: [],
    });
  });

  it("refuses POST /branches and creates no branch when the repository's default branch ref is missing on GitHub", async () => {
    const github = installGithubRefs({ main: "sha-main" }, "trunk");
    const server = stationWriteServer();

    const response = await server.inject({
      method: "POST",
      url: "/api/repos/acme/app/branches",
      headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
      payload: { branch: "lore/onboard/1234abcd" },
    });

    expect({
      status: response.statusCode,
      branchHead: github.refs.get("lore/onboard/1234abcd"),
      writes: github.writes,
    }).toEqual({
      status: 500,
      branchHead: undefined,
      writes: [],
    });
  });
});

function stationWriteServer() {
  const pool = makePool();
  const server = Hapi.server();

  setPool(pool as never);
  registerBearerScope(server, () => pool as never);
  server.route([createBranchRoute(), commitRoute()]);

  return server;
}

function onboardingDeps(
  scene: ReturnType<typeof installGithubRefs>,
): OnboardOnFloorDeps {
  return {
    floor: scene.floor,
    ensureBranch: async (repo, branch) =>
      ensureBranch((await projectFor(repo)).repo, branch),
    failTask: () => Promise.resolve(),
  };
}

function commitIngestWorkflow(server: Hapi.Server, branch: string) {
  return server.inject({
    method: "POST",
    url: "/api/repos/acme/app/commit",
    headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
    payload: {
      branch,
      path: INGEST_WORKFLOW_PATH,
      content: "name: Lore Ingest",
      message: "chore(lore): add ingest workflow",
    },
  });
}

function installGithubRefs(
  initial: Record<string, string>,
  defaultBranch = "main",
) {
  const refs = new Map(Object.entries(initial));
  const writes: RecordedGithubWrite[] = [];
  const events: RecordedGithubWrite[] = [];
  const floorState = buildRecordedFloor(events);

  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = requestUrlOf(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const pathname = decodeURIComponent(url.pathname);

    return routeGithubRef(
      { refs, writes, events, defaultBranch },
      { method, pathname, init },
    );
  }) as typeof fetch;

  return { refs, writes, events, ...floorState };
}

function buildRecordedFloor(events: RecordedGithubWrite[]): {
  floor: OnboardOnFloorDeps["floor"];
  startedBranch: () => string;
} {
  const recorded = recordedPlanFloor();
  let lastRef = "";

  return {
    floor: {
      runsOf: async (repo: string) => ({
        start: async (
          line: string,
          options: Parameters<FloorRuns["start"]>[1],
        ) => {
          lastRef = startedRepoRef(options);
          events.push({
            method: "POST",
            pathname: `/assembly-lines/${line}/start`,
            body: { repo: lastRef },
          });

          return new FloorRuns(repo, recorded.floor).start(line, options);
        },
      }),
      blobs: recorded.floor.blobs,
    },
    startedBranch: () => lastRef.split("@")[1] ?? "",
  };
}

function startedRepoRef(options: Parameters<FloorRuns["start"]>[1]): string {
  return options.startItems.repo?.ref ?? "";
}

interface GithubState {
  refs: Map<string, string>;
  writes: RecordedGithubWrite[];
  events: RecordedGithubWrite[];
  defaultBranch: string;
}

async function routeGithubRef(
  state: GithubState,
  request: { method: string; pathname: string; init?: RequestInit },
): Promise<Response> {
  if (request.method === "GET") {
    return readGithubResource(state, request.pathname);
  }

  return writeGithubResource(state, request);
}

function readGithubResource(state: GithubState, pathname: string): Response {
  if (pathname === "/repos/acme/app") {
    return jsonAnswer({ default_branch: state.defaultBranch }, 200);
  }
  const prefix = "/repos/acme/app/git/ref/heads/";

  if (!pathname.startsWith(prefix)) {
    return jsonAnswer({ message: "Not Found" }, 404);
  }
  const sha = state.refs.get(pathname.slice(prefix.length));

  return sha
    ? jsonAnswer({ object: { sha } }, 200)
    : jsonAnswer({ message: "Not Found" }, 404);
}

type WriteHandler = (
  state: GithubState,
  pathname: string,
  init?: RequestInit,
) => Promise<Response>;

const WRITE_HANDLERS: Record<string, WriteHandler> = {
  POST: postGithubResource,
  DELETE: (state, pathname) =>
    Promise.resolve(deleteGithubResource(state, pathname)),
  PUT: putGithubResource,
};

function writeGithubResource(
  state: GithubState,
  request: { method: string; pathname: string; init?: RequestInit },
): Promise<Response> {
  const handler = WRITE_HANDLERS[request.method];

  return handler
    ? handler(state, request.pathname, request.init)
    : Promise.resolve(jsonAnswer({ message: "Not Found" }, 404));
}

function postGithubResource(
  state: GithubState,
  pathname: string,
  init?: RequestInit,
): Promise<Response> {
  return pathname === "/repos/acme/app/git/refs"
    ? createGithubRef(state, init)
    : Promise.resolve(jsonAnswer({ message: "Not Found" }, 404));
}

function deleteGithubResource(state: GithubState, pathname: string): Response {
  return pathname.startsWith("/repos/acme/app/git/refs/heads/")
    ? deleteGithubRef(state, pathname)
    : jsonAnswer({ message: "Not Found" }, 404);
}

function putGithubResource(
  state: GithubState,
  pathname: string,
  init?: RequestInit,
): Promise<Response> {
  return pathname.startsWith("/repos/acme/app/contents/")
    ? commitGithubFile(state, pathname, init)
    : Promise.resolve(jsonAnswer({ message: "Not Found" }, 404));
}

async function createGithubRef(
  state: GithubState,
  init?: RequestInit,
): Promise<Response> {
  const body = await readJsonBody(init);
  const branch = String(body?.ref ?? "").replace(/^refs\/heads\//, "");
  const sha = String(body?.sha ?? "");
  const write = { method: "POST", pathname: "/repos/acme/app/git/refs", body };

  state.writes.push(write);
  state.events.push(write);

  if (state.refs.has(branch)) {
    return jsonAnswer({ message: "Reference already exists" }, 422);
  }
  state.refs.set(branch, sha);

  return jsonAnswer({ ref: `refs/heads/${branch}`, object: { sha } }, 201);
}

function deleteGithubRef(state: GithubState, pathname: string): Response {
  const branch = pathname.slice("/repos/acme/app/git/refs/heads/".length);
  const write = { method: "DELETE", pathname, body: null };

  state.writes.push(write);
  state.events.push(write);

  if (!state.refs.delete(branch)) {
    return jsonAnswer({ message: "Reference does not exist" }, 422);
  }

  return new Response(null, { status: 204 });
}

async function commitGithubFile(
  state: GithubState,
  pathname: string,
  init?: RequestInit,
): Promise<Response> {
  const body = await readJsonBody(init);
  const branch = String(body?.branch ?? "");

  if (!state.refs.has(branch)) {
    return jsonAnswer({ message: `Branch ${branch} not found` }, 404);
  }
  const write = { method: "PUT", pathname, body: { branch } };

  state.writes.push(write);
  state.events.push(write);
  state.refs.set(branch, "sha-committed");

  return jsonAnswer({ commit: { sha: "sha-committed" } }, 201);
}

function requestUrlOf(input: string | URL | Request): URL {
  if (typeof input === "string") {
    return new URL(input);
  }

  if (input instanceof URL) {
    return input;
  }

  return new URL(input.url);
}

async function readJsonBody(
  init?: RequestInit,
): Promise<Record<string, unknown> | null> {
  if (typeof init?.body !== "string") {
    return null;
  }

  return JSON.parse(init.body) as Record<string, unknown>;
}

function jsonAnswer(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}
