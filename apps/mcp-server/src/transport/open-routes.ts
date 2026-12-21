// The gateway's routes that need no bearer: the health probe, the protected resource metadata a person's client reads before it signs in (ADR-057), and the skills bundle.

import type { IncomingMessage, ServerResponse } from "node:http";
import type { CallerCheckFn } from "./caller-check.js";
import { asGatewayItself } from "./gateway-own-token.js";
import {
  answeredProtectedResource,
  type SignInAddresses,
} from "./protected-resource.js";
import { handleSkillsRequest } from "./skills-registry.js";

/** What the open routes need from the gateway's per-process wiring. */
export interface OpenRouteWiring {
  skillsRoot: string;
  check: CallerCheckFn;
  signIn?: SignInAddresses;
}

/** Health, sign-in metadata and skills, all deliberately open: the probe cannot hold a token, a client asks for the metadata before it has one, and the skills bundle is org conventions rather than secrets. Returns whether the request was answered here. */
export async function handledUnauthenticated(
  req: IncomingMessage,
  res: ServerResponse,
  url: string,
  wiring: OpenRouteWiring,
): Promise<boolean> {
  if (req.method === "GET" && url === "/healthz") {
    res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");

    return true;
  }

  if (answeredProtectedResource(req, res, wiring.signIn)) {
    return true;
  }

  return asGatewayItself(() =>
    handleSkillsRequest(req, res, wiring.skillsRoot, wiring.check),
  );
}
