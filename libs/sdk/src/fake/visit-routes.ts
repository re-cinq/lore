// The fake Lore's floor reads and answers: a run's bag, a station's visits, an answer to a visit and a blob's bytes.

import { enforceTrue } from "../lore-error.js";
import type { OperationOf, RequestOf } from "../operations.js";
import { refuse } from "./refusal.js";
import { route } from "./route.js";
import { runIn, type StoredRun } from "./state.js";

type StoredNode = StoredRun["nodes"][number];
type StoredVisit = StoredNode["visits"][number];
type Report = RequestOf<
  OperationOf<"/api/assembly-runs/{id}/visits/{visitId}/answer", "post">
>["body"]["payload"]["report"];

const ANSWERED_EVENT = "station_run.reported";

export const visitRoutes = [
  route("get", "/api/assembly-runs/{id}/bag", ({ state, params }) => {
    const { id, repo, line, outcome, bag } = runIn(state, params.id);

    return { run: { id, repo, lineId: line, outcome, reason: null }, bag };
  }),
  route("get", "/api/assembly-runs/{id}/visits", ({ state, params, query }) => {
    const run = runIn(state, params.id);
    const node = run.nodes.find(({ name }) => name === query.get("node"));
    const isOpen = query.get("open") === "true";

    return {
      visits: (node?.visits ?? [])
        .filter(({ closedAt }) => !isOpen || closedAt === null)
        .map((visit) => visitOf(run, node?.name ?? "", visit)),
    };
  }),
  route(
    "post",
    "/api/assembly-runs/{id}/visits/{visitId}/answer",
    ({ state, params, body }) => {
      const visit = visitIn(runIn(state, params.id), params.visitId);
      const key = `${params.id}/${visit.id}/${body.dedupeKey}`;
      const isRepeat = state.answered.has(key);

      enforceTrue(
        body.name === ANSWERED_EVENT,
        refuse(403),
        `only ${ANSWERED_EVENT} may be sent`,
      );
      enforceTrue(
        isRepeat || visit.closedAt === null,
        refuse(409),
        `visit ${visit.id} is already closed`,
      );

      if (!isRepeat) {
        close(visit, state.now(), body.payload.report);
        state.answered.add(key);
      }

      return { deadAt: null, droppedAt: null, lastError: null };
    },
  ),
  route(
    "get",
    "/api/assembly-runs/{id}/blobs/{hash}/bytes",
    ({ state, params }) => {
      const run = runIn(state, params.id);
      const blob = Object.entries(state.blobs).find(
        ([hash]) => hash === params.hash,
      )?.[1];

      enforceTrue(
        blob && referencedHashes(run).has(params.hash),
        refuse(404),
        `blob ${params.hash} not found`,
      );
      const base64 = blob.base64 ?? encoded(blob.text ?? "");

      return {
        hash: params.hash,
        mime: blob.mime,
        size: atob(base64).length,
        base64,
      };
    },
  ),
];

function visitOf(run: StoredRun, nodeId: string, visit: StoredVisit) {
  const { id, iteration, openedAt, closedAt, needs, report } = visit;

  return {
    id,
    nodeId,
    iteration,
    openedAt: openedAt ?? run.createdAt,
    closedAt,
    brief: { needs },
    report,
  };
}

function visitIn({ nodes }: StoredRun, visitId: string): StoredVisit {
  const visit = nodes
    .flatMap(({ visits }) => visits)
    .find(({ id }) => id === visitId);

  enforceTrue(visit, refuse(404), `visit ${visitId} not found`);

  return visit;
}

function close(visit: StoredVisit, at: string, report: Report): void {
  visit.openedAt ??= at;
  visit.closedAt = at;
  visit.report = {
    outcome: report.outcome,
    produced: report.produced ?? {},
    error: report.error ?? null,
  };
}

/** What a run refers to by hash: its start items and bag by ref, its visits by what they needed and produced. */
function referencedHashes({ startItems, bag, nodes }: StoredRun): Set<string> {
  const itemRefs = [...Object.values(startItems), ...Object.values(bag)].map(
    ({ ref }) => ref,
  );
  const visitRefs = nodes
    .flatMap(({ visits }) => visits)
    .flatMap(({ needs, report }) => [
      ...Object.values(needs),
      ...Object.values(report?.produced ?? {}),
    ]);

  return new Set([...itemRefs, ...visitRefs]);
}

function encoded(text: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}
