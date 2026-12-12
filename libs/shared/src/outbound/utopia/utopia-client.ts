// Utopia (deeplethe/utopia), the knowledge-graph service the spec→test→code chain is mirrored into: a per-source push surface and a person's surface for setting a repository's knowledge base up, reached with their session or their write token.

import {
  sourceCallsOf,
  type SessionCall,
  type SourceConfig,
} from "./utopia-source-requests.js";
import { enforceTrue } from "../../lib/enforce.js";
import { enforceBearer } from "./utopia-bearer.js";
import { answeredWithRetries } from "./utopia-retries.js";
import { baseCallsOf } from "./utopia-base-requests.js";
import { wireBody, type PushItem } from "../../domain/utopia/statements.js";
import type { IngestDocument } from "../../domain/utopia/memory/memory-documents.js";
import { edgeSetPushes, type EdgeSetPushes } from "./utopia-edge-sets.js";

/** `GITHUB_ORG` names the base memories and episodes with no onboarded repo are mirrored into, `<org>/memory`. */
export type UtopiaEnv = Partial<
  Record<
    "UTOPIA_API_URL" | "UTOPIA_TOKEN" | "UTOPIA_WORKSPACE_ID" | "GITHUB_ORG",
    string
  >
>;

export type { SourceConfig };

export interface UtopiaSource {
  id: string;
  /** The source's own ingest token (`utp_…`): it can push to this source and nothing else. */
  key: string;
}

export type PushAction =
  "created" | "updated" | "unchanged" | "marked_missing" | "duplicate";

export interface PushOutcome {
  action: PushAction;
}

/** An `api` source also answers `moved`: the content came back under a new identity. Either kind of source answers `duplicate` when another document in the knowledge base holds the same content. */
export interface DocumentPushOutcome {
  action: PushAction | "moved";
}

/** `open`: every member of the base's workspace reads it; `restricted`: only the people on the base's own member list (Utopia `migrations/0001_core.sql`). */
export type KnowledgeBaseVisibility = "open" | "restricted";

export interface KnowledgeBase {
  id: string;
  name: string;
  visibility?: KnowledgeBaseVisibility;
  /** The first base made in a workspace: Utopia keeps it `open` for good and refuses to delete it. */
  is_default?: boolean;
}

/** One person on a base's own member list, as Utopia lists it under `/kbs/{id}/members`. */
export interface KnowledgeBaseMember {
  user_id: string;
  email: string;
  role: string;
}

export interface UtopiaSession {
  listKnowledgeBases(workspaceId: string): Promise<KnowledgeBase[]>;
  /** Restricted unless told otherwise: its creator is its admin and no one else of the workspace sees it. */
  createKnowledgeBase(
    workspaceId: string,
    name: string,
    visibility?: KnowledgeBaseVisibility,
  ): Promise<KnowledgeBase>;
  /** Utopia takes this from a session JWT of an admin of the base only, not from a personal access token; the default base answers 422 `default_kb_open`. */
  restrictKnowledgeBase(kbId: string): Promise<KnowledgeBase>;
  /** Opens a base again to every member of its workspace, under the same session; how a restriction that hid the base from Lore is undone. */
  openKnowledgeBase(kbId: string): Promise<KnowledgeBase>;
  /** Answered to an admin of the base under a session JWT only. */
  listKnowledgeBaseMembers(kbId: string): Promise<KnowledgeBaseMember[]>;
  importOntology(
    kbId: string,
    turtle: string,
    filename: string,
  ): Promise<{ importId: string }>;
  bindKindWord(kbId: string, word: string, classKey: string): Promise<void>;
  createStatementsSource(
    kbId: string,
    name: string,
    config?: SourceConfig,
  ): Promise<UtopiaSource>;
  createApiSource(
    kbId: string,
    name: string,
    config?: SourceConfig,
  ): Promise<UtopiaSource>;
  patchSourceConfig(
    kbId: string,
    sourceId: string,
    config: SourceConfig,
  ): Promise<void>;
  cleanupMissing(kbId: string, sourceId: string): Promise<void>;
  reExtractSource(kbId: string, sourceId: string): Promise<void>;
  renameSource(kbId: string, sourceId: string, name: string): Promise<void>;
  /** Removes the source alone: Utopia keeps the documents it held, and their facts, in the base with no source; tombstone them and `cleanupMissing` first to remove them. */
  deleteSource(kbId: string, sourceId: string): Promise<void>;
}

export interface UtopiaClient extends EdgeSetPushes {
  pushStatements(
    source: UtopiaSource,
    pushed: PushItem,
    beforeAttempt?: () => Promise<void>,
  ): Promise<PushOutcome>;
  pushDocument(
    source: UtopiaSource,
    document: IngestDocument,
  ): Promise<DocumentPushOutcome>;
  /** Acts as a person: `bearer` is their session JWT or a personal access token with `write` scope (`utp_pat_…`); Utopia answers both the same. */
  withCredential(bearer: string): UtopiaSession;
}

export interface UtopiaClientOptions {
  /** The wait before the one retry a 429 or 5xx gets, and before a push that timed out is sent again. */
  retryDelayMs?: number;
  /** How long a push or a read waits for its answer. */
  requestTimeoutMs?: number;
  /** How long a heavy call, an ontology import, waits for its answer. */
  importTimeoutMs?: number;
}

export class UtopiaError extends Error {
  readonly status: number;
  /** The first 300 characters of what Utopia answered. */
  readonly body: string;

  constructor(status: number, body: string) {
    super(`utopia answered ${status}: ${body}`);
    this.name = "UtopiaError";
    this.status = status;
    this.body = body;
  }
}

/** False on a deployment that was given no Utopia, so the mirror stays off instead of failing every ingest. */
export function utopiaConfigured(env: UtopiaEnv = process.env): boolean {
  return Boolean(env.UTOPIA_API_URL);
}

/** True when the deployment holds a Utopia write token and the workspace to create bases in, so a repo's first ingest sets its knowledge base up without a person. */
export function utopiaAutoSetupConfigured(
  env: UtopiaEnv = process.env,
): boolean {
  return AUTO_SETUP_KEYS.every((key) => Boolean(env[key]));
}

const AUTO_SETUP_KEYS = [
  "UTOPIA_API_URL",
  "UTOPIA_TOKEN",
  "UTOPIA_WORKSPACE_ID",
] as const;

export function utopiaClientFrom(
  env: UtopiaEnv,
  options: UtopiaClientOptions = {},
): UtopiaClient {
  enforceTrue(
    env.UTOPIA_API_URL,
    Error,
    "UTOPIA_API_URL must be set to reach Utopia",
  );
  const request = utopiaRequester(env.UTOPIA_API_URL!, options);

  return {
    ...sourcePushes(request),
    ...edgeSetPushes(request),
    withCredential: (bearer) => sessionOf(request, bearer),
  };
}

/** Pushes under a source's own key: statements to a statements source, a whole document to an api source. */
function sourcePushes(
  request: Requester,
): Pick<UtopiaClient, "pushStatements" | "pushDocument"> {
  return {
    pushStatements: (source, pushed, beforeAttempt) =>
      request<PushOutcome>(`/sources/${source.id}/statements`, {
        token: source.key,
        json: wireBody(pushed),
        beforeAttempt,
        repeatable: true,
      }),
    pushDocument: (source, document) =>
      request<DocumentPushOutcome>(`/sources/${source.id}/ingest`, {
        token: source.key,
        json: document,
        repeatable: true,
      }),
  };
}

let client: UtopiaClient | undefined;

export function utopiaClient(): UtopiaClient {
  client ??= utopiaClientFrom(process.env);

  return client;
}

/** Requests to the routes under `/api/v1` of the deployment's URL. */
export function utopiaRequester(
  apiUrl: string,
  options: UtopiaClientOptions,
): Requester {
  return requester(`${apiUrl.replace(/\/+$/, "")}/api/v1`, {
    retryDelayMs: options.retryDelayMs ?? 500,
    requestTimeoutMs: options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
    importTimeoutMs: options.importTimeoutMs ?? IMPORT_TIMEOUT_MS,
  });
}

export interface RequestOptions {
  token: string;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  json?: unknown;
  form?: FormData;
  /** An ontology import plans against the whole base, writes every class and relation, and queues alignment: on a busy base it outlasts a push's wait by far. */
  heavy?: boolean;
  /** A push: Utopia keys it by its external id and answers the same content `unchanged`, so one that timed out is sent again. */
  repeatable?: boolean;
  beforeAttempt?: () => Promise<void>;
}

export type Requester = <T>(
  path: string,
  options: RequestOptions,
) => Promise<T>;

const BODY_EXCERPT = 300;

const REQUEST_TIMEOUT_MS = 30_000;

const IMPORT_TIMEOUT_MS = 5 * 60_000;

interface RequesterTiming {
  retryDelayMs: number;
  requestTimeoutMs: number;
  importTimeoutMs: number;
}

/** A 429 or 5xx is retried once and a push that timed out is sent again (`answeredWithRetries`); any other refusal throws a `UtopiaError` at once. */
function requester(base: string, timing: RequesterTiming): Requester {
  return async <T>(path: string, options: RequestOptions): Promise<T> => {
    const timeoutMs = options.heavy
      ? timing.importTimeoutMs
      : timing.requestTimeoutMs;
    const response = await answeredWithRetries(
      () => send(`${base}${path}`, options, timeoutMs),
      { delayMs: timing.retryDelayMs, repeatable: options.repeatable ?? false },
    );

    enforceTrue(
      response.ok,
      () =>
        new UtopiaError(response.status, response.body.slice(0, BODY_EXCERPT)),
      "",
    );

    return JSON.parse(response.body) as T;
  };
}

interface Answer {
  ok: boolean;
  status: number;
  body: string;
}

async function send(
  url: string,
  options: RequestOptions,
  timeoutMs: number,
): Promise<Answer> {
  enforceBearer(options.token);
  await options.beforeAttempt?.();
  const response = await fetch(url, {
    method: options.method ?? "POST",
    signal: AbortSignal.timeout(timeoutMs),
    headers: headersOf(options),
    body: options.form ?? JSON.stringify(options.json),
  });

  return {
    ok: response.ok,
    status: response.status,
    body: await response.text(),
  };
}

function headersOf(options: RequestOptions): Record<string, string> {
  const json = options.json === undefined;

  return {
    authorization: `Bearer ${options.token}`,
    ...(json ? {} : { "content-type": "application/json" }),
  };
}

function sessionOf(request: Requester, bearer: string): UtopiaSession {
  const call: SessionCall = { request, bearer };

  return {
    listKnowledgeBases: (workspaceId) => listKnowledgeBases(call, workspaceId),
    createKnowledgeBase: (workspaceId, name, visibility = "restricted") =>
      createKnowledgeBase(call, workspaceId, { name, visibility }),
    ...baseCallsOf(call),
    importOntology: (kbId, turtle, filename) =>
      importOntology(call, kbId, { turtle, filename }),
    bindKindWord: (kbId, word, classKey) =>
      bindKindWord(call, kbId, word, classKey),
    ...sourceCallsOf(call),
  };
}

function listKnowledgeBases(
  { request, bearer }: SessionCall,
  workspaceId: string,
): Promise<KnowledgeBase[]> {
  return request(`/workspaces/${workspaceId}/kbs`, {
    token: bearer,
    method: "GET",
  });
}

function createKnowledgeBase(
  { request, bearer }: SessionCall,
  workspaceId: string,
  wanted: { name: string; visibility: KnowledgeBaseVisibility },
): Promise<KnowledgeBase> {
  return request<KnowledgeBase>(`/workspaces/${workspaceId}/kbs`, {
    token: bearer,
    json: { ...wanted, kind: "knowledge", ontology_packs: [] },
  });
}

async function bindKindWord(
  { request, bearer }: SessionCall,
  kbId: string,
  word: string,
  classKey: string,
): Promise<void> {
  await request(`/kbs/${kbId}/review/alignment/kind-words/${word}`, {
    token: bearer,
    json: { class: classKey },
  });
}

async function importOntology(
  { request, bearer }: SessionCall,
  kbId: string,
  file: { turtle: string; filename: string },
): Promise<{ importId: string }> {
  const form = new FormData();

  form.append(
    "file",
    new Blob([file.turtle], { type: "text/turtle" }),
    file.filename,
  );
  const imported = await request<{ import_id: string }>(
    `/kbs/${kbId}/ontology/imports`,
    { token: bearer, form, heavy: true },
  );

  return { importId: imported.import_id };
}
