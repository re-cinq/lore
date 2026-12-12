// The edge-set route under the `test-coverage` source's own key (re-cinq/utopia RC-055): one whole set per request, deleted by its key as a query parameter, since a set key holds `/`.

import type {
  EdgeSetOutcome,
  EdgeSetRequest,
} from "../../domain/utopia/test-coverage/coverage-edges.js";
import type { Requester } from "./utopia-client.js";

type Source = { id: string; key: string };

export interface EdgeSetPushes {
  /** Replaces one whole set; a set is keyed by its key and revision, so one that timed out is sent again. */
  putEdgeSet(
    source: Source,
    request: EdgeSetRequest,
    beforeAttempt?: () => Promise<void>,
  ): Promise<EdgeSetOutcome>;
  /** The same as writing the set with no edges. */
  deleteEdgeSet(
    source: Source,
    set: string,
    beforeAttempt?: () => Promise<void>,
  ): Promise<EdgeSetOutcome>;
}

export function edgeSetPushes(request: Requester): EdgeSetPushes {
  const send = sendTo(request);

  return {
    putEdgeSet: (source, json, before) =>
      send(source, { path: "edge-sets", method: "PUT", json }, before),
    deleteEdgeSet: (source, set, before) =>
      send(
        source,
        { path: `edge-sets?set=${encodeURIComponent(set)}`, method: "DELETE" },
        before,
      ),
  };
}

interface EdgeSetCall {
  path: string;
  method: "PUT" | "DELETE";
  json?: EdgeSetRequest;
}

function sendTo(request: Requester) {
  return (
    source: Source,
    { path, ...options }: EdgeSetCall,
    beforeAttempt?: () => Promise<void>,
  ) =>
    request<EdgeSetOutcome>(`/sources/${source.id}/${path}`, {
      ...options,
      token: source.key,
      beforeAttempt,
      repeatable: true,
    });
}
