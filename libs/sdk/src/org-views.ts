// The organization's views (specs/lore-sdk FR-013): its onboarded repositories, memory, episodes, runs and line starts.

import type { LoreHttp } from "./lore-http.js";
import type { AnswerOf, OperationOf, RequestOf } from "./operations.js";

type MemoryOperation = OperationOf<"/api/memory", "post">;
type MemoryAction = RequestOf<MemoryOperation>["body"];
type Without<Action extends MemoryAction["action"]> = Omit<
  Extract<MemoryAction, { action: Action }>,
  "action"
>;
type MemoryAnswer = AnswerOf<MemoryOperation>;
type Episode = RequestOf<OperationOf<"/api/episode", "post">>["body"];
type ProjectsQuery = RequestOf<
  OperationOf<"/api/repos/onboarded", "get">
>["query"];
type IssueSearchQuery = RequestOf<OperationOf<"/api/issues", "get">>["query"];
type WireRunsQuery = RequestOf<OperationOf<"/api/floor-runs", "get">>["query"];
type RunsQuery = {
  [Field in keyof Omit<WireRunsQuery, "startItems">]?: Field extends "open"
    ? true
    : WireRunsQuery[Field];
};
type VisitsQuery = { node: string; open?: true };
type VisitAnswer = RequestOf<
  OperationOf<"/api/assembly-runs/{id}/visits/{visitId}/answer", "post">
>["body"];
type LineStart = RequestOf<
  OperationOf<"/api/floor/assembly-lines/{lineId}/start", "post">
>["body"];

/** The hits of a memory search: the one shape of the memory route's answers that carries a score. */
export type MemoryHits = Extract<MemoryAnswer, Array<{ score: number }>>;

export function orgViews(http: LoreHttp) {
  return {
    projects: projectsView(http),
    issues: issuesView(http),
    memory: memoryView(http),
    episodes: {
      write: (episode: Episode) =>
        http.call({ method: "post", path: "/api/episode" }, { body: episode }),
    },
    runs: { ...runsView(http), ...visitsView(http), ...answersView(http) },
    blobs: blobsView(http),
    lines: {
      start: (lineId: string, start: LineStart) =>
        http.call(
          { method: "post", path: "/api/floor/assembly-lines/{lineId}/start" },
          { params: { lineId }, body: start },
        ),
    },
  };
}

function projectsView(http: LoreHttp) {
  return {
    list: (query: ProjectsQuery = {}) =>
      http.call({ method: "get", path: "/api/repos/onboarded" }, { query }),
    organisation: ({ archived }: { archived?: false } = {}) =>
      http.call(
        { method: "get", path: "/api/github/repositories" },
        { query: { archived: archived === false ? "false" : undefined } },
      ),
  };
}

function issuesView(http: LoreHttp) {
  return {
    /** The issues of every onboarded repository the token may read, by label or creator; a repository whose read failed is in `failed`. */
    search: ({
      labels,
      ...query
    }: Omit<IssueSearchQuery, "labels"> & { labels?: string[] }) =>
      http.call(
        { method: "get", path: "/api/issues" },
        { query: { labels: labels?.join(","), ...query } },
      ),
  };
}

function memoryView(http: LoreHttp) {
  const memory = (body: MemoryAction) =>
    http.call({ method: "post", path: "/api/memory" }, { body });

  return {
    write: (write: Without<"write">) => memory({ action: "write", ...write }),
    search: async (search: Without<"search">) =>
      (await memory({ action: "search", ...search })) as MemoryHits,
  };
}

function runsView(http: LoreHttp) {
  return {
    list: (query: RunsQuery = {}) =>
      http.call(
        { method: "get", path: "/api/floor-runs" },
        { query: { ...query, open: wireOpen(query.open), startItems: "true" } },
      ),
    get: (id: string) =>
      http.call(
        { method: "get", path: "/api/assembly-runs/{id}" },
        { params: { id } },
      ),
    nodeLogs: (id: string, node: string) =>
      http.call(
        { method: "get", path: "/api/assembly-runs/{id}/nodes/{name}/logs" },
        { params: { id, name: node } },
      ),
  };
}

function visitsView(http: LoreHttp) {
  return {
    bag: (id: string) =>
      http.call(
        { method: "get", path: "/api/assembly-runs/{id}/bag" },
        { params: { id } },
      ),
    visits: (id: string, { node, open }: VisitsQuery) =>
      http.call(
        { method: "get", path: "/api/assembly-runs/{id}/visits" },
        { params: { id }, query: { node, open: wireOpen(open) } },
      ),
  };
}

function answersView(http: LoreHttp) {
  return {
    answerVisit: (id: string, visitId: string, answer: VisitAnswer) =>
      http.call(
        {
          method: "post",
          path: "/api/assembly-runs/{id}/visits/{visitId}/answer",
        },
        { params: { id, visitId }, body: answer },
      ),
  };
}

function wireOpen(open: true | undefined): "true" | undefined {
  return open === undefined ? undefined : "true";
}

function blobsView(http: LoreHttp) {
  return {
    get: async (hash: string, { run }: { run: string }) => {
      const { base64, mime } = await http.call(
        { method: "get", path: "/api/assembly-runs/{id}/blobs/{hash}/bytes" },
        { params: { id: run, hash } },
      );

      return { bytes: bytesOf(base64), mime };
    },
  };
}

function bytesOf(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}

/** The views of the organization, which the client carries itself. @useDeclaredType */
export type OrgViews = ReturnType<typeof orgViews>;
