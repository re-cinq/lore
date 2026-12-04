// What each SDK route takes and answers, read from the generated `paths`: a request's path parameters, query and body, and its 2xx answer. Nothing here is declared by hand.

import type { paths } from "./generated/schema.js";
import type { Method } from "./routes.js";

export type Path = keyof paths;

export type OperationOf<P extends Path, M extends Method> = NonNullable<
  paths[P][M]
>;

type JsonOf<Holder> = Holder extends {
  content: { "application/json": infer Body };
}
  ? Body
  : null;

type Success = 200 | 201 | 202;

export type AnswerOf<Operation> = Operation extends {
  responses: infer Responses;
}
  ? JsonOf<Responses[keyof Responses & Success]>
  : never;

type PathParamsOf<Operation> = Operation extends {
  parameters: { path: infer Params };
}
  ? Params
  : never;

type QueryOf<Operation> = Operation extends {
  parameters: { query?: infer Query };
}
  ? Query
  : never;

type BodyOf<Operation> = Operation extends { requestBody: infer Body }
  ? JsonOf<Body>
  : never;

/** A part the route does not take is `never` or, read from an optional `never`, `undefined`: either leaves the key out. */
type Field<Key extends string, Value> = [Value] extends [undefined]
  ? unknown
  : Record<Key, Value>;

/** The parts of a request its route declares, each required when the route has it. */
export type RequestOf<Operation> = Field<"params", PathParamsOf<Operation>> &
  Field<"query", QueryOf<Operation>> &
  Field<"body", BodyOf<Operation>>;

/** The untyped request the transport sends: what `RequestOf` narrows. */
export interface WireRequest {
  params?: Record<string, string | number>;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
}
