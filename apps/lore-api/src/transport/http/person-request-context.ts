import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { AsyncLocalStorage } from "node:async_hooks";
import type {
  Lifecycle,
  Request,
  ResponseToolkit,
  RouteOptions,
  Server,
  ServerRoute,
} from "@hapi/hapi";
import { setAppClientWriteGuard } from "@re-cinq/lore-shared/project/lib/app-client-guard.js";
import { principalOf } from "./bearer-scope.js";

/** The request of the person's session a handler is serving; null while it serves any other caller. */
const servingPerson = new AsyncLocalStorage<Request | null>();

/** The person's request the running code is serving, also from a hook or a port the handler awaits, which is handed no request; null when no person is behind it. */
export function servedPersonRequest(): Request | null {
  return servingPerson.getStore() ?? null;
}

/** The GitHub numeric id of the person whose request the running code is serving; undefined for any other caller. */
export function servedPersonGithubId(): number | undefined {
  const request = servedPersonRequest();

  return request
    ? (principalOf(request).user?.githubId ?? undefined)
    : undefined;
}

/** FR-311: while a handler serves a person's session, a GitHub write through the App's client throws instead of acting as the App. */
export function registerPersonAppClientGuard(server: Server): void {
  setAppClientWriteGuard(refusePersonAppWrite);
  const route = server.route.bind(server);

  // The handler is wrapped, not an extension: a store entered in a lifecycle extension does not reach the handler's async chain.
  server.route = ((routes: ServerRoute | ServerRoute[]) =>
    route(
      Array.isArray(routes)
        ? routes.map(withPersonContext)
        : withPersonContext(routes),
    )) as Server["route"];
}

/** The guard's check: throws while the running code serves a person's request. */
export function refusePersonAppWrite(method: string, path: string): void {
  enforceTrue(
    !servingPerson.getStore(),
    Error,
    `a person's request must not ${method} ${path} on GitHub through the App's client; act with the person's token (actingEnv)`,
  );
}

function withPersonContext(definition: ServerRoute): ServerRoute {
  const { options } = definition;
  const handler =
    definition.handler ??
    (typeof options === "object" ? options.handler : undefined);

  if (typeof handler !== "function") {
    return definition;
  }
  const wrapped = (request: Request, h: ResponseToolkit) =>
    servingPerson.run(isPerson(request) ? request : null, () =>
      handler.call(undefined, request, h),
    ) as Lifecycle.ReturnValue;

  return definition.handler
    ? { ...definition, handler: wrapped }
    : {
        ...definition,
        options: { ...(options as RouteOptions), handler: wrapped },
      };
}

function isPerson(request: Request): boolean {
  return request.auth.isAuthenticated && principalOf(request).user !== null;
}
