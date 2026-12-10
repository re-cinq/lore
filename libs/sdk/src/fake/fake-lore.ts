// The fake Lore (specs/lore-sdk FR-022 to FR-024): lore-api's SDK routes answered from a seed held in memory. A request passes the token and scope check lore-api makes, then its route; every answer is checked against the contract before it leaves, so the fake cannot answer what lore-api would not.

import { z } from "zod";
import { checkedAnswer, pathOf, validatorOf } from "../answer-check.js";
import { CONTRACT } from "../generated/contract.js";
import { describe, enforceTrue } from "../lore-error.js";
import { gitRoutes } from "./git-routes.js";
import { gitWriteRoutes } from "./git-write-routes.js";
import { issueRoutes } from "./issue-routes.js";
import { knowledgeRoutes } from "./knowledge-routes.js";
import { orgRoutes } from "./org-routes.js";
import { Refusal, refuse } from "./refusal.js";
import { repoRoutes } from "./repo-routes.js";
import { runRoutes } from "./run-routes.js";
import type { FakeRoute } from "./route.js";
import { parseSeed } from "./seed.js";
import { stateOf, type FakeState } from "./state.js";

/** What a token may be given: lore-api's token scopes. */
export const SCOPES = ["read", "write", "task", "webhook", "admin"] as const;
export type Scope = (typeof SCOPES)[number];

/** What a fake Lore's token carries unless told otherwise: enough to read and write, not to switch a loop. */
export const DEFAULT_SCOPES: readonly Scope[] = ["read", "write"];

export interface FakeRequest {
  method: string;
  /** The path and query, `/api/floor-runs?limit=2`. */
  url: string;
  authorization?: string;
  body?: unknown;
}

export interface FakeAnswer {
  status: number;
  body: unknown;
}

export interface FakeLoreOptions {
  token: string;
  scopes?: readonly Scope[];
  /** The time the fake stamps on what it writes; the clock's when not named. */
  now?: () => string;
}

export interface FakeLore {
  answer: (request: FakeRequest) => FakeAnswer;
}

export const FAKE_ROUTES: readonly FakeRoute[] = [
  ...repoRoutes,
  ...issueRoutes,
  ...gitRoutes,
  ...gitWriteRoutes,
  ...knowledgeRoutes,
  ...orgRoutes,
  ...runRoutes,
];

const PATTERNS = FAKE_ROUTES.map((route) => ({
  route,
  pattern: new RegExp(`^${route.path.replace(/\{(\w+)\}/g, "(?<$1>[^/]+)")}$`),
}));

const bodyValidators = new Map<string, z.ZodType>();

/** A fake Lore holding `seed`; throws naming the first path of a seed that does not fit. */
export function createFakeLore(
  seed: unknown,
  { token, scopes = DEFAULT_SCOPES, now = clock }: FakeLoreOptions,
): FakeLore {
  const state = stateOf(parseSeed(seed), now);

  return {
    answer: (request) => {
      try {
        return { status: 200, body: served(state, { token, scopes }, request) };
      } catch (error) {
        return refusalOf(error);
      }
    },
  };
}

function clock(): string {
  return new Date().toISOString();
}

function refusalOf(error: unknown): FakeAnswer {
  return {
    status: error instanceof Refusal ? error.status : 500,
    body: { error: error instanceof Error ? error.message : String(error) },
  };
}

interface Access {
  token: string;
  scopes: readonly Scope[];
}

function served(state: FakeState, access: Access, request: FakeRequest) {
  const url = new URL(request.url, "http://fake");
  const { route, pattern } = routeFor(request.method, url.pathname);
  const key = describe(route);

  enforceAllowed(access, CONTRACT.scopes[key], request.authorization);

  return checkedAnswer(
    route,
    200,
    route.handle({
      state,
      params: paramsOf(pattern, url.pathname),
      query: url.searchParams,
      body: checkedBody(key, request.body),
    }),
  );
}

function routeFor(method: string, pathname: string) {
  const found = PATTERNS.find(
    ({ route, pattern }) =>
      route.method === method.toLowerCase() && pattern.test(pathname),
  );

  enforceTrue(
    found,
    refuse(501),
    `the fake Lore does not serve ${method.toUpperCase()} ${pathname}`,
  );

  return found;
}

function paramsOf(pattern: RegExp, pathname: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(pattern.exec(pathname)?.groups ?? {}).map(
      ([name, value]) => [name, decodeURIComponent(value)],
    ),
  );
}

/** lore-api's own order and words: no token, a token it does not know, a token without the route's scope (`admin` carries every scope). */
function enforceAllowed(
  { token, scopes }: Access,
  required: string | null,
  authorization: string | undefined,
): void {
  enforceTrue(authorization, refuse(401), "unauthorized");
  enforceTrue(
    authorization === `Bearer ${token}`,
    refuse(401),
    "invalid token",
  );
  enforceTrue(
    required === null ||
      scopes.includes("admin") ||
      scopes.includes(required as Scope),
    refuse(403),
    "insufficient scope",
  );
}

/** The body, when it fits the schema lore-api publishes for the route; a 400 naming the first field that does not. */
function checkedBody(key: string, body: unknown): unknown {
  const validator = bodyValidatorOf(key);

  if (validator === null) {
    return undefined;
  }
  const parsed = validator.safeParse(body);

  enforceTrue(
    parsed.success,
    refuse(400),
    `invalid request body at ${failureIn(parsed.error)}`,
  );

  return body;
}

function bodyValidatorOf(key: string): z.ZodType | null {
  const schema = CONTRACT.requests[key];

  if (schema === null) {
    return null;
  }
  const validator = bodyValidators.get(key) ?? validatorOf(schema);

  bodyValidators.set(key, validator);

  return validator;
}

/** The first failure of a body check, `title: Invalid input`; nothing for a body that passed. */
function failureIn(error: z.ZodError | undefined): string {
  return (error?.issues ?? [])
    .slice(0, 1)
    .map((issue) => `${pathOf(issue.path)}: ${issue.message}`)
    .join("");
}
