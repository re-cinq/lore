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
type RunsQuery = RequestOf<OperationOf<"/api/floor-runs", "get">>["query"];
type LineStart = RequestOf<
  OperationOf<"/api/floor/assembly-lines/{lineId}/start", "post">
>["body"];

/** The hits of a memory search: the one shape of the memory route's answers that carries a score. */
export type MemoryHits = Extract<MemoryAnswer, Array<{ score: number }>>;

export function orgViews(http: LoreHttp) {
  return {
    projects: projectsView(http),
    memory: memoryView(http),
    episodes: {
      write: (episode: Episode) =>
        http.call({ method: "post", path: "/api/episode" }, { body: episode }),
    },
    runs: runsView(http),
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
      http.call({ method: "get", path: "/api/floor-runs" }, { query }),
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

/** The views of the organization, which the client carries itself. @useDeclaredType */
export type OrgViews = ReturnType<typeof orgViews>;
