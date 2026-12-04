// One request to lore-api and the answer it turns into: the checked 2xx body, or a LoreError. It sends once and never retries (FR-019), and the token lives in a private field, so it reaches no message, log or error (FR-011).

import { checkedAnswer } from "./answer-check.js";
import { describe, LoreError, refusalOf } from "./lore-error.js";
import type {
  AnswerOf,
  OperationOf,
  Path,
  RequestOf,
  WireRequest,
} from "./operations.js";
import type { Method } from "./routes.js";

/** How long a call waits for lore-api before it rejects with `unreachable`, unless the client names its own. */
export const DEFAULT_TIMEOUT_MS = 30_000;

export interface LoreHttpOptions {
  url: string;
  token: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export class LoreHttp {
  readonly #url: string;
  readonly #token: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;

  constructor({
    url,
    token,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    fetch: fetchImpl = fetch,
  }: LoreHttpOptions) {
    this.#url = url.replace(/\/+$/, "");
    this.#token = token;
    this.#timeoutMs = timeoutMs;
    this.#fetch = fetchImpl;
  }

  async call<P extends Path, M extends Method>(
    operation: { method: M; path: P },
    request: RequestOf<OperationOf<P, M>>,
  ): Promise<AnswerOf<OperationOf<P, M>>> {
    const wire = request as WireRequest;
    const { answer, body } = await this.#send(operation, wire);

    if (!answer.ok) {
      throw refusalOf(operation, {
        status: answer.status,
        body,
        retryAfter: answer.headers.get("retry-after"),
      });
    }

    return checkedAnswer(operation, answer.status, body) as AnswerOf<
      OperationOf<P, M>
    >;
  }

  async #send(
    operation: { method: Method; path: string },
    request: WireRequest,
  ): Promise<{ answer: Response; body: unknown }> {
    try {
      const answer = await this.#fetch(this.#urlOf(operation.path, request), {
        ...this.#init(operation.method, request.body),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });

      return { answer, body: await bodyOf(answer) };
    } catch {
      throw new LoreError({
        code: "unreachable",
        message: `${describe(operation)}: Lore did not answer at ${this.#url} within ${this.#timeoutMs} ms`,
      });
    }
  }

  #urlOf(path: string, { params, query }: WireRequest): string {
    return this.#url + filled(path, params) + search(query);
  }

  #init(method: Method, body: unknown): RequestInit {
    return {
      method: method.toUpperCase(),
      headers: {
        ...(this.#token === ""
          ? {}
          : { authorization: `Bearer ${this.#token}` }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    };
  }
}

function filled(path: string, params: WireRequest["params"] = {}): string {
  return path.replace(/\{(\w+)\}/g, (_, name: string) =>
    encodeURIComponent(String(params[name])),
  );
}

function search(query: WireRequest["query"] = {}): string {
  const pairs = Object.entries(query).flatMap(([name, value]) =>
    value === undefined ? [] : [[name, String(value)] as [string, string]],
  );

  return pairs.length === 0 ? "" : `?${new URLSearchParams(pairs).toString()}`;
}

/** JSON when the answer is JSON, its text otherwise, null when it is empty. */
async function bodyOf(answer: Response): Promise<unknown> {
  const text = await answer.text();

  if (text === "") {
    return null;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}
