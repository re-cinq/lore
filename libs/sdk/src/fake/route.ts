// One route of the fake Lore: the lore-api operation it stands in for, and what it answers. The body it takes and the answer it gives are that operation's generated types.

import type { AnswerOf, OperationOf, Path, RequestOf } from "../operations.js";
import type { Method } from "../routes.js";
import { enforceTrue } from "../lore-error.js";
import { refuse } from "./refusal.js";
import { repoIn, type FakeState, type RepoState } from "./state.js";

export const REPO = "/api/repos/{owner}/{repo}";

export interface Call<Body = unknown> {
  state: FakeState;
  params: Record<string, string>;
  query: URLSearchParams;
  body: Body;
}

type BodyOf<Operation> =
  RequestOf<Operation> extends { body: infer Body } ? Body : undefined;

export interface FakeRoute {
  method: Method;
  path: string;
  handle: (call: Call) => unknown;
}

export function route<P extends Path, M extends Method>(
  method: M,
  path: P,
  handle: (
    call: Call<BodyOf<OperationOf<P, M>>>,
  ) => AnswerOf<OperationOf<P, M>>,
): FakeRoute {
  return { method, path, handle: handle as (call: Call) => unknown };
}

/** The repository a repository route names in its path. */
export function repoOf({ state, params }: Call): RepoState {
  return repoIn(state, `${params.owner}/${params.repo}`);
}

/** The share of the query's words `text` holds, 0 to 1. */
export function scoreOf(query: string, text: string): number {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const held = words.filter((word) => text.toLowerCase().includes(word));

  return words.length === 0 ? 0 : held.length / words.length;
}

/** The `limit` of a query, `fallback` when it names none; a limit that is not a whole number above zero is a 400, as from lore-api. */
export function limitOf(query: URLSearchParams, fallback: number): number {
  const limit = Number(query.get("limit") ?? fallback);

  enforceTrue(
    Number.isInteger(limit) && (limit > 0 || !query.has("limit")),
    refuse(400),
    "limit must be a whole number above zero",
  );

  return limit;
}
