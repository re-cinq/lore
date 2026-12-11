// The lore-api routes this SDK calls (specs/lore-sdk FR-012, FR-013). The SDK's contract is cut from openapi.json by this list, and lore-api's guard checks each is typed end to end.

export type Method = "get" | "post" | "put" | "patch" | "delete";

export interface OperationRef {
  method: Method;
  path: string;
}

const REPO = "/api/repos/{owner}/{repo}";

export const SDK_ROUTES = [
  { method: "post", path: "/api/context" },
  { method: "get", path: "/api/repo-tasks" },
  { method: "get", path: `${REPO}/loops` },
  { method: "put", path: `${REPO}/loops/{key}` },
  { method: "delete", path: `${REPO}/loops/{key}/pause` },
  {
    method: "post",
    path: `${REPO}/loops/implementation/tickets/{issue}/start`,
  },
  { method: "get", path: `${REPO}/plans` },
  { method: "post", path: `${REPO}/plans/{id}/approve` },
  { method: "get", path: `${REPO}/issues` },
  { method: "post", path: `${REPO}/issues` },
  { method: "get", path: `${REPO}/issues/{number}` },
  { method: "patch", path: `${REPO}/issues/{number}` },
  { method: "post", path: `${REPO}/issues/{number}/labels` },
  { method: "delete", path: `${REPO}/issues/{number}/labels/{label}` },
  { method: "get", path: `${REPO}/issues/{number}/comments` },
  { method: "post", path: `${REPO}/issues/{number}/comments` },
  { method: "get", path: `${REPO}/collaborators/{login}/permission` },
  { method: "get", path: `${REPO}/tickets/search` },
  { method: "get", path: `${REPO}/knowledge/search` },
  { method: "get", path: `${REPO}/knowledge/items` },
  { method: "get", path: `${REPO}/trace/{kind}` },
  { method: "post", path: "/api/memory" },
  { method: "post", path: "/api/episode" },
  { method: "get", path: "/api/repos/onboarded" },
  { method: "get", path: "/api/issues" },
  { method: "get", path: "/api/floor-runs" },
  { method: "get", path: "/api/assembly-runs/{id}" },
  { method: "get", path: "/api/assembly-runs/{id}/nodes/{name}/logs" },
  { method: "get", path: "/api/assembly-runs/{id}/bag" },
  { method: "get", path: "/api/assembly-runs/{id}/visits" },
  {
    method: "post",
    path: "/api/assembly-runs/{id}/visits/{visitId}/answer",
  },
  { method: "get", path: "/api/assembly-runs/{id}/blobs/{hash}/bytes" },
  { method: "post", path: "/api/floor/assembly-lines/{lineId}/start" },
  { method: "get", path: `${REPO}/git` },
  { method: "get", path: `${REPO}/git/file` },
  { method: "get", path: `${REPO}/git/branch` },
  { method: "get", path: `${REPO}/git/compare` },
  { method: "get", path: `${REPO}/git/commits` },
  { method: "get", path: `${REPO}/git/commits/{sha}` },
  { method: "get", path: `${REPO}/git/commits/{sha}/files` },
  { method: "get", path: `${REPO}/git/checks` },
  { method: "get", path: `${REPO}/git/pulls` },
  { method: "get", path: `${REPO}/git/pulls/{number}` },
  { method: "get", path: `${REPO}/git/login` },
  { method: "post", path: `${REPO}/git/branches` },
  { method: "put", path: `${REPO}/git/branch` },
  { method: "post", path: `${REPO}/git/commits` },
  { method: "post", path: `${REPO}/git/pulls` },
  { method: "patch", path: `${REPO}/git/pulls/{number}` },
  { method: "get", path: `${REPO}/pulls/{number}/files` },
  { method: "get", path: "/api/github/repositories" },
] as const satisfies readonly OperationRef[];
