import { REPLACES_BRANCH } from "./station-http-refusals.js";
import { enforceTrue } from "../../../lib/enforce.js";
import { bearerJsonHeaders } from "./http-auth.js";
import type { CreateBranchOptions, FileChange } from "./github-port.js";
import type { PullDraft } from "../pulls/pull-requests-port.js";
import { Project } from "./project.js";
import { ChunksHttp } from "../chunks/chunks-http.js";
import type { IssueRef, IssueFilter, IssueEdit } from "./github-port.js";
import { issueRefOfRow } from "./platform-github-issue-parts.js";
import type { PullRef } from "../pulls/pull-requests-port.js";
import type { CiConclusion } from "../pulls/pull-requests-port.js";
import type { TraceDocument } from "../../../domain/spec-trace/assemble-trace-document.js";
import { TaskStoreHttp } from "../tasks/task-store-http.js";
import {
  LoreClient,
  LoreError,
  type components,
  type ProjectViews,
} from "@re-cinq/lore-sdk";

/** HTTP-backed Project for detection pods (proxies Lore API; ADR-031 D6/D7). */

interface HttpConfig {
  baseUrl: string;
  repo: string;
  token?: string;
  fetchImpl: typeof fetch;
}

/** A station pod holds no database and no App credentials (D7), so every read and write it makes is one of these calls against the repo-scoped API. */
function makeHttp(cfg: HttpConfig) {
  const headers = bearerJsonHeaders(cfg.token);
  const base = `${cfg.baseUrl}/api/repos/${cfg.repo}`;

  const call = { fetchImpl: cfg.fetchImpl, base, headers };

  return {
    get: <T>(path: string, query: Record<string, string> = {}): Promise<T> =>
      httpGet<T>(call, path, query),
    post: <T>(path: string, body: unknown): Promise<T> =>
      httpSend<T>(call, "POST", path, body),
    put: <T>(path: string, body: unknown): Promise<T> =>
      httpSend<T>(call, "PUT", path, body),
  };
}

interface HttpCall {
  fetchImpl: typeof fetch;
  base: string;
  headers: Record<string, string>;
}

const HTTP_TOO_MANY_REQUESTS = 429;
const RATE_LIMITED_GET_ATTEMPTS = 5;

function httpGet<T>(
  call: HttpCall,
  path: string,
  query: Record<string, string>,
): Promise<T> {
  const qs = new URLSearchParams(query).toString();

  return unwrap(
    getPastRateLimit(call, `${call.base}${path}${qs ? `?${qs}` : ""}`),
    `GET ${path}`,
  );
}

/** Every station of a Monday tick reads through one stations token, whose per-minute budget a few repos' spec reads spend in seconds (spec-upkeep run fd10373c, 2026-11-16): a GET waits out lore-api's Retry-After instead of failing the visit. */
async function getPastRateLimit(
  call: HttpCall,
  url: string,
): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const res = await call.fetchImpl(url, { headers: call.headers });

    if (
      res.status !== HTTP_TOO_MANY_REQUESTS ||
      attempt === RATE_LIMITED_GET_ATTEMPTS
    ) {
      return res;
    }
    await sleep(retryAfterMs(res));
  }
}

function retryAfterMs(res: Response): number {
  const seconds = Number(res.headers.get("Retry-After"));

  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 60_000;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function httpSend<T>(
  call: HttpCall,
  method: "POST" | "PUT",
  path: string,
  body: unknown,
): Promise<T> {
  return unwrap(
    call.fetchImpl(`${call.base}${path}`, {
      method,
      headers: call.headers,
      body: JSON.stringify(body),
    }),
    `${method} ${path}`,
  );
}

/** The parsed body, or a throw naming the call that failed and lore-api's own reason — a bare `500` sent plan 3b3a67af's issues station hunting through logs for a trust refusal lore-api had already put in words. */
async function unwrap<T>(
  pending: Promise<Response>,
  label: string,
): Promise<T> {
  const res = await pending;

  if (!res.ok) {
    const reason = await refusalReason(res);

    throw new Error(
      `${label} failed: ${res.status}${reason ? ` — ${reason}` : ""}`,
    );
  }

  return (await res.json()) as T;
}

// lore-api answers `{ error }`; any other body, or none, adds nothing to the status.
async function refusalReason(res: Response): Promise<string | null> {
  const text = await res.text().catch(() => "");

  try {
    const parsed = JSON.parse(text) as { error?: unknown };

    return typeof parsed.error === "string" ? parsed.error : null;
  } catch {
    return null;
  }
}

type Http = ReturnType<typeof makeHttp>;

/** GitHubPort subset: issue list/create + branch/commit (backfill). */

class GitHubHttp {
  constructor(
    private readonly http: Http,
    private readonly lore: ProjectViews,
  ) {}
  readonly name = "github-http";
  isConfigured(): boolean {
    return true;
  }
  async listIssues(_repo: string, filter?: IssueFilter): Promise<IssueRef[]> {
    const state = filter?.state ?? "open";

    const { issues } = await pastRateLimit(() =>
      this.lore.issues.list({
        state,
        ...(filter?.labels?.length ? { labels: filter.labels.join(",") } : {}),
      }),
    );

    return issues.map(issueRefOfRow);
  }
  /** HTTP client already repo-scoped; repo argument unused. */
  async listLabels(_repo: string): Promise<string[]> {
    return (await this.http.get<{ labels: string[] }>("/labels")).labels;
  }

  async createIssue(
    _repo: string,
    title: string,
    body: string,
    labels?: string[],
  ): Promise<IssueRef> {
    return this.lore.issues.create({ title, body, labels });
  }
  async addSubIssue(
    _repo: string,
    parentNumber: number,
    childNumber: number,
  ): Promise<void> {
    await this.http.post(`/issues/${parentNumber}/sub-issues`, {
      child: childNumber,
    });
  }
  async updateIssue(
    _repo: string,
    number: number,
    edit: IssueEdit,
  ): Promise<void> {
    await this.lore.issues.update(number, edit);
  }
  async createBranch(
    _repo: string,
    branch: string,
    base?: string,
    options?: CreateBranchOptions,
  ): Promise<void> {
    enforceTrue(!Object.keys(options ?? {}).length, Error, REPLACES_BRANCH);
    await this.http.post("/branches", { branch, base });
  }
  async commitFile(
    _repo: string,
    branch: string,
    { path, content, message }: FileChange,
  ): Promise<void> {
    await this.http.post("/commit", { branch, path, content, message });
  }
}

/** PullRequestsPort subset: open + ciConclusion. */
class PullsHttp {
  constructor(private readonly http: Http) {}
  async open(
    _repo: string,
    branch: string,
    { title, body, base, labels }: PullDraft,
  ): Promise<PullRef> {
    return this.http.post<PullRef>("/pulls", {
      branch,
      title,
      body,
      base,
      labels,
    });
  }
  async ciConclusion(_repo: string, ref: string): Promise<CiConclusion> {
    return (
      await this.http.get<{ conclusion: CiConclusion }>("/ci-conclusion", {
        ref,
      })
    ).conclusion;
  }
}

/** TracePort subset: document. lore-api checks the document against the traceability graph's own shape; the SDK only knows the union of every kind it serves. */
class TraceHttp {
  constructor(private readonly lore: ProjectViews) {}
  async document(_repo: string, filePath: string): Promise<TraceDocument> {
    return (await pastRateLimit(() =>
      this.lore.trace.read("document", { path: filePath }),
    )) as TraceDocument;
  }
}

/** SettingsPort subset: isOnboarded. */
class SettingsHttp {
  constructor(private readonly http: Http) {}
  async isOnboarded(_repo: string): Promise<boolean> {
    return (await this.http.get<{ onboarded: boolean }>("/onboarded"))
      .onboarded;
  }
}

export interface StationProjectEnv {
  LORE_API_URL?: string;
  LORE_STATION_TOKEN?: string;
  LORE_INGEST_TOKEN?: string;
}

/** Compose the pod-only Project for repo (requires LORE_API_URL). */
export function createStationProject(
  repo: string,
  env: StationProjectEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Project {
  const baseUrl = env.LORE_API_URL;

  enforceTrue(baseUrl, Error, "createStationProject requires LORE_API_URL");
  const token = env.LORE_STATION_TOKEN ?? env.LORE_INGEST_TOKEN;
  const http = makeHttp({ baseUrl, repo, token, fetchImpl });
  const lore = loreViews(repo, { baseUrl, token, fetchImpl });

  const ports = new Map<string, unknown>([
    ["chunks", new ChunksHttp(baseUrl, repo, token, fetchImpl)],
    ["github", new GitHubHttp(http, lore)],
    ["pulls", new PullsHttp(http)],
    ["trace", new TraceHttp(lore)],
    ["tasks", new TaskStoreHttp(http)],
    ["settings", new SettingsHttp(http)],
  ]);

  return new Project(repo, ports, env as NodeJS.ProcessEnv);
}

export interface TicketSearchRequest {
  repo: string;
  query: string;
  state: "open" | "closed" | "all";
  limit: number;
}

/** What lore-api's ticket search answers, as its contract types it. */
export type TicketSearchAnswer = components["schemas"]["TicketSearchResults"];

/** Searches the repository's tickets through lore-api, which holds the Utopia client the stations do not (specs/ticket-search). */
export async function searchTicketsOverHttp(
  { repo, query, state, limit }: TicketSearchRequest,
  env: StationProjectEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<TicketSearchAnswer> {
  const baseUrl = env.LORE_API_URL;

  enforceTrue(baseUrl, Error, "searchTicketsOverHttp requires LORE_API_URL");
  const token = env.LORE_STATION_TOKEN ?? env.LORE_INGEST_TOKEN;

  return pastRateLimit(() =>
    loreViews(repo, { baseUrl, token, fetchImpl }).tickets.search({
      query,
      state,
      limit,
    }),
  );
}

/** A station waited on lore-api with no limit before its calls went through the SDK; filing an issue must not be abandoned at the SDK's 30-second default while lore-api still files it, or the next attempt files it twice. */
const STATION_CALL_TIMEOUT_MS = 5 * 60_000;

interface LoreAt {
  baseUrl: string;
  token?: string;
  fetchImpl: typeof fetch;
}

/** The SDK's views of `repo`; with no token configured, a pod talks to an unauthenticated local API and sends none. */
function loreViews(
  repo: string,
  { baseUrl, token, fetchImpl }: LoreAt,
): ProjectViews {
  return new LoreClient({
    url: baseUrl,
    token: token ?? "",
    fetch: fetchImpl,
    timeoutMs: STATION_CALL_TIMEOUT_MS,
  }).project(repo);
}

/** Every station of a Monday tick reads through one stations token, whose per-minute budget a few repos' spec reads spend in seconds (spec-upkeep run fd10373c, 2026-11-16): a read waits out lore-api's Retry-After instead of failing the visit. The SDK never retries by itself (specs/lore-sdk FR-019), so the wait is the adapter's. */
async function pastRateLimit<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      const wait = rateLimitWaitMs(error);

      if (wait === null || attempt === RATE_LIMITED_GET_ATTEMPTS) {
        throw error;
      }
      await sleep(wait);
    }
  }
}

/** How long lore-api asked to be left alone, a minute when it did not say; null for any other failure, which is not waited out. */
function rateLimitWaitMs(error: unknown): number | null {
  return error instanceof LoreError && error.code === "rate_limited"
    ? (error.retryAfterSeconds ?? 60) * 1000
    : null;
}
