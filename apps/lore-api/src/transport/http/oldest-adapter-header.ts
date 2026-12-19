/** The oldest adapter release this server serves, on every /api/* answer (specs/npx-install FR-033). */

import Boom from "@hapi/boom";
import type { Request, ResponseToolkit, Server } from "@hapi/hapi";
import {
  OLDEST_ADAPTER_HEADER,
  OLDEST_SERVED_ADAPTER,
} from "@re-cinq/lore-shared/oldest-served-adapter.js";

export function registerOldestAdapterHeader(server: Server): void {
  server.ext("onPreResponse", namePreResponse);
}

function namePreResponse(request: Request, h: ResponseToolkit) {
  if (!request.path.startsWith("/api/")) {
    return h.continue;
  }
  const { response } = request;

  if (Boom.isBoom(response)) {
    const { headers } = response.output;

    headers[OLDEST_ADAPTER_HEADER] = OLDEST_SERVED_ADAPTER;

    return h.continue;
  }
  response.header(OLDEST_ADAPTER_HEADER, OLDEST_SERVED_ADAPTER);

  return h.continue;
}
