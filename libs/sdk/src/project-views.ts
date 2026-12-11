// A repository's views (specs/lore-sdk FR-012): each method is one lore-api route, its arguments and answer typed by that route's contract.

import {
  enforceTrue,
  LoreError,
  loreError,
  type LoreErrorCode,
} from "./lore-error.js";
import { gitView } from "./git-views.js";
import type { LoreHttp } from "./lore-http.js";
import type { AnswerOf, OperationOf, RequestOf } from "./operations.js";

const REPO = "/api/repos/{owner}/{repo}";

type ContextBody = RequestOf<OperationOf<"/api/context", "post">>["body"];
type LoopKind = RequestOf<
  OperationOf<`${typeof REPO}/loops/{key}`, "put">
>["params"]["key"];
type IssueDraft = RequestOf<
  OperationOf<`${typeof REPO}/issues`, "post">
>["body"];
type IssueListOperation = OperationOf<`${typeof REPO}/issues`, "get">;
type IssueOperation = OperationOf<`${typeof REPO}/issues/{number}`, "get">;
type IssueListQuery = Omit<RequestOf<IssueListOperation>["query"], "detail">;
type IssueList = AnswerOf<IssueListOperation>;
type Issue = AnswerOf<IssueOperation>;
type DetailedIssueList = {
  issues: Array<
    IssueList["issues"][number] &
      Required<Pick<IssueList["issues"][number], "body" | "author">>
  >;
};
type DetailedIssue = Issue &
  Required<Pick<Issue, "labels" | "author" | "pullRequest">>;

/** What the issue reads answer: the fields `detail: true` asks for are in the type only when it is asked. */
interface IssueReads {
  list(query: IssueListQuery & { detail: true }): Promise<DetailedIssueList>;
  list(query?: IssueListQuery & { detail?: false }): Promise<IssueList>;
  get(number: number, options: { detail: true }): Promise<DetailedIssue>;
  get(number: number, options?: { detail?: false }): Promise<Issue>;
}
type IssueEdit = RequestOf<
  OperationOf<`${typeof REPO}/issues/{number}`, "patch">
>["body"];
type PlanApproval = RequestOf<
  OperationOf<`${typeof REPO}/plans/{id}/approve`, "post">
>["body"];
type TicketQuery = RequestOf<
  OperationOf<`${typeof REPO}/tickets/search`, "get">
>["query"];
type KnowledgeSearch = RequestOf<
  OperationOf<`${typeof REPO}/knowledge/search`, "get">
>["query"];
type KnowledgeKind = RequestOf<
  OperationOf<`${typeof REPO}/knowledge/items`, "get">
>["query"]["kind"];
type TraceQuery = RequestOf<
  OperationOf<`${typeof REPO}/trace/{kind}`, "get">
>["query"];

/** What `context.build` takes: the question, and optionally the token budget. The backend is always the context builder (FR-014). */
export interface ContextRequest {
  query: NonNullable<ContextBody["query"]>;
  max_tokens?: ContextBody["max_tokens"];
}

const SWITCH_ON = { enabled: true } as const;
const SWITCH_OFF = { enabled: false } as const;

interface RepoParams {
  owner: string;
  repo: string;
}

export function projectViews(http: LoreHttp, repo: string) {
  const [owner, name] = ownerAndName(repo);
  const params = { owner, repo: name };

  return {
    context: contextView(http, repo),
    tasks: tasksView(http, repo),
    loops: { ...loopSwitches(http, params), ...loopActions(http, params) },
    plans: plansView(http, params),
    issues: issueViews(http, params),
    tickets: ticketsView(http, params),
    knowledge: knowledgeView(http, params),
    trace: traceView(http, params),
    git: gitView(http, params),
  };
}

function contextView(http: LoreHttp, repo: string) {
  return {
    build: async (request: ContextRequest) => {
      const answer = await http.call(
        { method: "post", path: "/api/context" },
        { body: { ...request, repo, backend: "lore-v2" } },
      );

      enforceBuilderAnswered(answer.builder);

      return answer;
    },
  };
}

function tasksView(http: LoreHttp, repo: string) {
  return {
    recent: (limit?: number) =>
      http.call(
        { method: "get", path: "/api/repo-tasks" },
        { query: { repo, limit } },
      ),
  };
}

function loopSwitches(http: LoreHttp, params: RepoParams) {
  const loop = { method: "put", path: `${REPO}/loops/{key}` } as const;

  return {
    list: () => http.call({ method: "get", path: `${REPO}/loops` }, { params }),
    enable: (key: LoopKind) =>
      http.call(loop, { params: { ...params, key }, body: SWITCH_ON }),
    disable: (key: LoopKind) =>
      http.call(loop, { params: { ...params, key }, body: SWITCH_OFF }),
  };
}

function loopActions(http: LoreHttp, params: RepoParams) {
  return {
    resume: (key: LoopKind) =>
      http.call(
        { method: "delete", path: `${REPO}/loops/{key}/pause` },
        { params: { ...params, key } },
      ),
    startTicket: (issue: number) =>
      http.call(
        {
          method: "post",
          path: `${REPO}/loops/implementation/tickets/{issue}/start`,
        },
        { params: { ...params, issue } },
      ),
  };
}

function plansView(http: LoreHttp, params: RepoParams) {
  return {
    list: () => http.call({ method: "get", path: `${REPO}/plans` }, { params }),
    approve: (id: string, approval: PlanApproval) =>
      http.call(
        { method: "post", path: `${REPO}/plans/{id}/approve` },
        { params: { ...params, id }, body: approval },
      ),
  };
}

function issueViews(http: LoreHttp, params: RepoParams) {
  return {
    ...issueReads(http, params),
    ...issueWrites(http, params),
    ...issueLabels(http, params),
    ...issueTalk(http, params),
    ...issueAccess(http, params),
  };
}

function issueReads(http: LoreHttp, params: RepoParams): IssueReads {
  return {
    list: ((query: IssueListQuery & { detail?: boolean } = {}) =>
      http.call(
        { method: "get", path: `${REPO}/issues` },
        {
          params,
          query: { ...query, detail: query.detail ? "true" : undefined },
        },
      )) as IssueReads["list"],
    get: ((number: number, { detail }: { detail?: boolean } = {}) =>
      http.call(
        { method: "get", path: `${REPO}/issues/{number}` },
        {
          params: { ...params, number },
          query: { detail: detail ? "true" : undefined },
        },
      )) as IssueReads["get"],
  };
}

function issueWrites(http: LoreHttp, params: RepoParams) {
  return {
    create: (draft: IssueDraft) =>
      http.call(
        { method: "post", path: `${REPO}/issues` },
        { params, body: draft },
      ),
    update: (number: number, edit: IssueEdit) =>
      http.call(
        { method: "patch", path: `${REPO}/issues/{number}` },
        { params: { ...params, number }, body: edit },
      ),
  };
}

function issueLabels(http: LoreHttp, params: RepoParams) {
  const labels = `${REPO}/issues/{number}/labels`;

  return {
    addLabels: (number: number, names: string[]) =>
      http.call(
        { method: "post", path: labels },
        { params: { ...params, number }, body: { labels: names } },
      ),
    removeLabel: (number: number, label: string) =>
      http.call(
        { method: "delete", path: `${labels}/{label}` },
        { params: { ...params, number, label } },
      ),
  };
}

function issueTalk(http: LoreHttp, params: RepoParams) {
  const comments = `${REPO}/issues/{number}/comments`;

  return {
    comments: (number: number) =>
      http.call(
        { method: "get", path: comments },
        { params: { ...params, number } },
      ),
    comment: (number: number, body: string) =>
      http.call(
        { method: "post", path: comments },
        { params: { ...params, number }, body: { body } },
      ),
  };
}

function issueAccess(http: LoreHttp, params: RepoParams) {
  return {
    canWrite: async (login: string) => {
      const permission = await http.call(
        { method: "get", path: `${REPO}/collaborators/{login}/permission` },
        { params: { ...params, login } },
      );

      return permission.canWrite;
    },
  };
}

function ticketsView(http: LoreHttp, params: RepoParams) {
  return {
    search: (query: TicketQuery) =>
      http.call(
        { method: "get", path: `${REPO}/tickets/search` },
        { params, query },
      ),
  };
}

/** What Lore keeps of the repository in its knowledge layer: documents, coverage, history, issues, memories and episodes. */
function knowledgeView(http: LoreHttp, params: RepoParams) {
  return {
    search: (query: KnowledgeSearch) =>
      http.call(
        { method: "get", path: `${REPO}/knowledge/search` },
        { params, query },
      ),
    fetch: (kind: KnowledgeKind, key: string) =>
      http.call(
        { method: "get", path: `${REPO}/knowledge/items` },
        { params, query: { kind, key } },
      ),
  };
}

function traceView(http: LoreHttp, params: RepoParams) {
  return {
    read: (kind: string, query: TraceQuery = {}) =>
      http.call(
        { method: "get", path: `${REPO}/trace/{kind}` },
        { params: { ...params, kind }, query },
      ),
  };
}

/** The views of one repository, as `LoreClient.project` gives them. @useDeclaredType */
export type ProjectViews = ReturnType<typeof projectViews>;

function ownerAndName(repo: string): [string, string] {
  const parts = repo.split("/");

  enforceTrue(
    parts.length === 2 && parts.every((part) => part !== ""),
    loreError("bad_request"),
    `project: "${repo}" is not a repository; name it as owner/name`,
  );

  return [parts[0], parts[1]];
}

const BUILDER_REFUSALS: Record<"off" | "failed", [LoreErrorCode, string]> = {
  off: [
    "context_builder_off",
    "the context builder is switched off for this organization",
  ],
  failed: [
    "context_builder_failed",
    "the context builder failed for this question",
  ],
};

/** The template assembly answering for a builder that is switched off or failed is not what `context.build` promises. */
function enforceBuilderAnswered(builder: "on" | "off" | "failed"): void {
  if (builder === "on") {
    return;
  }
  const [code, reason] = BUILDER_REFUSALS[builder];

  throw new LoreError({ code, message: `POST /api/context: ${reason}` });
}
