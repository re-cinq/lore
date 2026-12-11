import { describe, expectTypeOf, it } from "vitest";
import {
  LoreClient,
  type components,
  type MemoryHits,
  type ProjectViews,
} from "./index.js";
import { createTestLore, startFakeLore, type Seed } from "./testing.js";

type Schemas = components["schemas"];
type LoopKind = Schemas["LoopSwitch"]["key"];
type KnowledgeKind =
  "docs" | "coverage" | "history" | "issues" | "memories" | "episodes";
type RunArg = Awaited<
  ReturnType<LoreClient["runs"]["get"]>
>["line"]["args"][string];

describe("the public types", () => {
  it("types body on the issue list rows and pullRequest on the issue for detail true", () => {
    const _detailed = (views: ProjectViews) =>
      views.issues.list({ detail: true });
    const _detailedIssue = (views: ProjectViews) =>
      views.issues.get(1, { detail: true });

    expectTypeOf<
      Awaited<ReturnType<typeof _detailed>>["issues"][number]["body"]
    >().toEqualTypeOf<string | null>();
    expectTypeOf<
      Awaited<ReturnType<typeof _detailedIssue>>["pullRequest"]
    >().toEqualTypeOf<boolean>();
  });

  it("pins every repository view to its route's request and answer", () => {
    expectTypeOf<ProjectViews["context"]["build"]>()
      .parameter(0)
      .toEqualTypeOf<{ query: string; max_tokens?: number }>();
    expectTypeOf<
      ProjectViews["context"]["build"]
    >().returns.resolves.toEqualTypeOf<Schemas["AssembledContext"]>();
    expectTypeOf<ProjectViews["tasks"]["recent"]>().parameters.toEqualTypeOf<
      [limit?: number]
    >();
    expectTypeOf<
      ProjectViews["tasks"]["recent"]
    >().returns.resolves.toEqualTypeOf<Schemas["RepoTaskList"]>();
    expectTypeOf<
      ProjectViews["loops"]["list"]
    >().returns.resolves.toEqualTypeOf<Schemas["RepoLoops"]>();
    expectTypeOf<ProjectViews["loops"]["enable"]>().parameters.toEqualTypeOf<
      [key: LoopKind]
    >();
    expectTypeOf<
      ProjectViews["loops"]["enable"]
    >().returns.resolves.toEqualTypeOf<Schemas["LoopSwitch"]>();
    expectTypeOf<
      ProjectViews["loops"]["disable"]
    >().returns.resolves.toEqualTypeOf<Schemas["LoopSwitch"]>();
    expectTypeOf<ProjectViews["loops"]["resume"]>().parameters.toEqualTypeOf<
      [key: LoopKind]
    >();
    expectTypeOf<
      ProjectViews["loops"]["resume"]
    >().returns.resolves.toEqualTypeOf<Schemas["LoopResume"]>();
    expectTypeOf<
      ProjectViews["loops"]["startTicket"]
    >().parameters.toEqualTypeOf<[issue: number]>();
    expectTypeOf<
      ProjectViews["loops"]["startTicket"]
    >().returns.resolves.toEqualTypeOf<Schemas["LoopTicketStart"]>();
    expectTypeOf<
      ProjectViews["plans"]["list"]
    >().returns.resolves.toEqualTypeOf<Schemas["PlanList"]>();
    expectTypeOf<ProjectViews["plans"]["approve"]>().parameters.toEqualTypeOf<
      [id: string, approval: { approvedBy: string }]
    >();
    expectTypeOf<
      ProjectViews["plans"]["approve"]
    >().returns.resolves.toEqualTypeOf<Schemas["PlanApproved"]>();
    expectTypeOf<
      Awaited<ReturnType<ProjectViews["issues"]["list"]>>
    >().toEqualTypeOf<Schemas["RepoIssueList"]>();
    expectTypeOf<ProjectViews["issues"]["get"]>().toBeCallableWith(7);
    expectTypeOf<
      Awaited<ReturnType<ProjectViews["issues"]["get"]>>
    >().toEqualTypeOf<Schemas["Issue"]>();
    expectTypeOf<ProjectViews["issues"]["create"]>()
      .parameter(0)
      .toEqualTypeOf<{ title: string; body: string; labels?: string[] }>();
    expectTypeOf<
      ProjectViews["issues"]["create"]
    >().returns.resolves.toEqualTypeOf<Schemas["RepoIssueCreated"]>();
    expectTypeOf<
      ProjectViews["issues"]["update"]
    >().returns.resolves.toEqualTypeOf<Schemas["IssueUpdated"]>();
    expectTypeOf<ProjectViews["issues"]["update"]>()
      .parameter(1)
      .toEqualTypeOf<{
        title?: string;
        body?: string;
        labels?: string[];
        state?: "open" | "closed";
      }>();
    expectTypeOf<ProjectViews["issues"]["list"]>().toBeCallableWith({
      state: "all",
      labels: "lore-managed",
      creator: "alice",
    });
    expectTypeOf<
      ProjectViews["issues"]["addLabels"]
    >().parameters.toEqualTypeOf<[number: number, labels: string[]]>();
    expectTypeOf<
      ProjectViews["issues"]["addLabels"]
    >().returns.resolves.toEqualTypeOf<Schemas["IssueLabelsAdded"]>();
    expectTypeOf<
      ProjectViews["issues"]["removeLabel"]
    >().parameters.toEqualTypeOf<[number: number, label: string]>();
    expectTypeOf<
      ProjectViews["issues"]["removeLabel"]
    >().returns.resolves.toEqualTypeOf<Schemas["IssueLabelRemoved"]>();
    expectTypeOf<ProjectViews["issues"]["comments"]>().parameters.toEqualTypeOf<
      [number: number]
    >();
    expectTypeOf<
      ProjectViews["issues"]["comments"]
    >().returns.resolves.toEqualTypeOf<Schemas["IssueComments"]>();
    expectTypeOf<ProjectViews["issues"]["comment"]>().parameters.toEqualTypeOf<
      [number: number, body: string]
    >();
    expectTypeOf<
      ProjectViews["issues"]["comment"]
    >().returns.resolves.toEqualTypeOf<Schemas["IssueCommentPosted"]>();
    expectTypeOf<ProjectViews["issues"]["canWrite"]>().parameters.toEqualTypeOf<
      [login: string]
    >();
    expectTypeOf<
      ProjectViews["issues"]["canWrite"]
    >().returns.resolves.toEqualTypeOf<boolean>();
    expectTypeOf<
      ProjectViews["tickets"]["search"]
    >().returns.resolves.toEqualTypeOf<Schemas["TicketSearchResults"]>();
    expectTypeOf<ProjectViews["knowledge"]["search"]>()
      .parameter(0)
      .toEqualTypeOf<{
        query: string;
        kind?: KnowledgeKind;
        limit?: number;
        offset?: number;
      }>();
    expectTypeOf<
      ProjectViews["knowledge"]["search"]
    >().returns.resolves.toEqualTypeOf<Schemas["KnowledgeSearchResults"]>();
    expectTypeOf<ProjectViews["knowledge"]["fetch"]>().parameters.toEqualTypeOf<
      [kind: KnowledgeKind, key: string]
    >();
    expectTypeOf<
      ProjectViews["knowledge"]["fetch"]
    >().returns.resolves.toEqualTypeOf<Schemas["KnowledgeItem"]>();
    expectTypeOf<ProjectViews["trace"]["read"]>()
      .parameter(0)
      .toEqualTypeOf<string>();
    expectTypeOf<
      ProjectViews["trace"]["read"]
    >().returns.resolves.toEqualTypeOf<Schemas["TraceRead"]>();
  });

  it("pins every organization view to its route's request and answer", () => {
    expectTypeOf<LoreClient["projects"]["list"]>().parameters.toEqualTypeOf<
      [query?: { limit?: number; offset?: number }]
    >();
    expectTypeOf<
      LoreClient["projects"]["list"]
    >().returns.resolves.toEqualTypeOf<Schemas["OnboardedRepos"]>();
    expectTypeOf<
      LoreClient["memory"]["write"]
    >().returns.resolves.toEqualTypeOf<Schemas["MemoryOperationResult"]>();
    expectTypeOf<
      LoreClient["memory"]["search"]
    >().returns.resolves.toEqualTypeOf<MemoryHits>();
    expectTypeOf<MemoryHits[number]["score"]>().toEqualTypeOf<number>();
    expectTypeOf<
      LoreClient["episodes"]["write"]
    >().returns.resolves.toEqualTypeOf<Schemas["EpisodeWritten"]>();
    expectTypeOf<LoreClient["runs"]["list"]>().returns.resolves.toEqualTypeOf<
      Schemas["FloorRunPage"]
    >();
    expectTypeOf<LoreClient["runs"]["list"]>().parameters.toEqualTypeOf<
      [
        query?: {
          status?: "queued" | "running" | "finished" | "failed";
          open?: true;
          repo?: string;
          line?: string;
          cursor?: string;
          limit?: number;
        },
      ]
    >();
    expectTypeOf<{ open: true }>().toExtend<
      NonNullable<Parameters<LoreClient["runs"]["list"]>[0]>
    >();
    expectTypeOf<
      NonNullable<Parameters<LoreClient["runs"]["list"]>[0]>
    >().not.toHaveProperty("startItems");
    expectTypeOf<LoreClient["runs"]["bag"]>().parameters.toEqualTypeOf<
      [id: string]
    >();
    expectTypeOf<LoreClient["runs"]["bag"]>().returns.resolves.toEqualTypeOf<
      Schemas["RunBag"]
    >();
    expectTypeOf<LoreClient["runs"]["visits"]>().parameters.toEqualTypeOf<
      [id: string, query: { node: string; open?: true }]
    >();
    expectTypeOf<LoreClient["runs"]["visits"]>().returns.resolves.toEqualTypeOf<
      Schemas["RunVisits"]
    >();
    expectTypeOf<LoreClient["runs"]["answerVisit"]>().parameters.toEqualTypeOf<
      [
        id: string,
        visitId: string,
        answer: {
          name: string;
          payload: {
            report: {
              outcome: string;
              produced?: { [key: string]: string };
              error?: string;
            };
            reportedBy?: string;
          };
          dedupeKey: string;
        },
      ]
    >();
    expectTypeOf<
      LoreClient["runs"]["answerVisit"]
    >().returns.resolves.toEqualTypeOf<Schemas["VisitAnswered"]>();
    expectTypeOf<LoreClient["blobs"]["get"]>().parameters.toEqualTypeOf<
      [hash: string, query: { run: string }]
    >();
    expectTypeOf<LoreClient["blobs"]["get"]>().returns.resolves.toEqualTypeOf<{
      bytes: Uint8Array;
      mime: string;
    }>();
    expectTypeOf<LoreClient["runs"]["get"]>().parameters.toEqualTypeOf<
      [id: string]
    >();
    expectTypeOf<LoreClient["runs"]["get"]>().returns.resolves.toEqualTypeOf<
      Schemas["AssemblyRunRead"]
    >();
    expectTypeOf<LoreClient["runs"]["nodeLogs"]>().parameters.toEqualTypeOf<
      [id: string, node: string]
    >();
    expectTypeOf<
      LoreClient["runs"]["nodeLogs"]
    >().returns.resolves.toEqualTypeOf<Schemas["NodeLogs"]>();
    expectTypeOf<LoreClient["lines"]["start"]>().returns.resolves.toEqualTypeOf<
      Schemas["LineStartedRun"]
    >();
  });

  it("builds a LoreClient from a url and token, timeoutMs optional, or from the environment", () => {
    expectTypeOf(LoreClient).constructorParameters.toEqualTypeOf<
      [
        {
          url: string;
          token: string;
          timeoutMs?: number;
          fetch?: typeof fetch;
        },
      ]
    >();
    expectTypeOf(LoreClient.fromEnv).returns.toEqualTypeOf<LoreClient>();
  });

  it("names the seven loop kinds a loop switch takes, so a misspelt kind does not compile", () => {
    expectTypeOf<LoopKind>().toEqualTypeOf<
      | "implementation"
      | "review"
      | "merge"
      | "triage"
      | "upkeep"
      | "digest"
      | "tickets"
    >();
    expectTypeOf<"reveiw">().not.toExtend<LoopKind>();
  });

  it("answers a run's args as JSON values, which undefined is not, rather than any or unknown", () => {
    expectTypeOf<
      Awaited<
        ReturnType<ProjectViews["loops"]["list"]>
      >["loops"][number]["paused"]
    >().not.toBeAny();
    expectTypeOf<RunArg>().toExtend<Schemas["JsonValue"]>();
    expectTypeOf<Schemas["JsonValue"]>().toExtend<RunArg>();
    expectTypeOf<undefined>().not.toExtend<RunArg>();
  });

  it("takes the same typed seed in startFakeLore as in createTestLore, so a misspelt part does not compile", () => {
    type ServerSeed = NonNullable<Parameters<typeof startFakeLore>[0]>["seed"];

    expectTypeOf<ServerSeed>().toEqualTypeOf<Seed | undefined>();
    expectTypeOf(createTestLore).parameter(0).toEqualTypeOf<Seed | undefined>();
    expectTypeOf<{ repo: object }>().not.toExtend<Seed>();
  });
});

describe("the public types of the git view", () => {
  type Git = ProjectViews["git"];
  const _comparisons = (git: Git) => ({
    without: git.compare("main", "x"),
    with: git.compare("main", "x", { commits: true }),
  });

  type Pull = Schemas["GitPull"];

  it("pins every git read to its route's arguments and answer", () => {
    expectTypeOf<Git["repository"]>().parameters.toEqualTypeOf<[]>();
    expectTypeOf<Git["repository"]>().returns.resolves.toEqualTypeOf<
      Schemas["GitRepository"]
    >();
    expectTypeOf<Git["file"]>().parameters.toEqualTypeOf<
      [path: string, options?: { ref?: string }]
    >();
    expectTypeOf<Git["file"]>().returns.resolves.toEqualTypeOf<
      Schemas["GitFile"]
    >();
    expectTypeOf<Git["branch"]>().parameters.toEqualTypeOf<[name: string]>();
    expectTypeOf<Git["branch"]>().returns.resolves.toEqualTypeOf<
      Schemas["GitBranch"]
    >();
    expectTypeOf<Git["compare"]>().toBeCallableWith("main", "x");
    expectTypeOf<Git["compare"]>().toBeCallableWith("main", "x", {
      commits: true,
    });
    expectTypeOf<
      Awaited<ReturnType<typeof _comparisons>["without"]>
    >().toEqualTypeOf<Omit<Schemas["GitCompare"], "commits">>();
    expectTypeOf<
      Awaited<ReturnType<typeof _comparisons>["with"]>["commits"]
    >().toEqualTypeOf<
      { sha: string; message: string; author: string | null }[]
    >();
    expectTypeOf<Git["commitInfo"]>().parameters.toEqualTypeOf<[sha: string]>();
    expectTypeOf<Git["commitInfo"]>().returns.resolves.toEqualTypeOf<
      Schemas["GitCommit"]
    >();
    expectTypeOf<Git["commits"]>().parameters.toEqualTypeOf<
      [options?: { ref?: string; limit?: number }]
    >();
    expectTypeOf<Git["commits"]>().returns.resolves.toEqualTypeOf<
      Schemas["GitCommits"]
    >();
    expectTypeOf<Git["commitFiles"]>().parameters.toEqualTypeOf<
      [sha: string]
    >();
    expectTypeOf<Git["commitFiles"]>().returns.resolves.toEqualTypeOf<
      Schemas["GitCommitFiles"]
    >();
    expectTypeOf<Git["pullFiles"]>().parameters.toEqualTypeOf<
      [number: number]
    >();
    expectTypeOf<Git["pullFiles"]>().returns.resolves.toEqualTypeOf<
      Schemas["PullFiles"]
    >();
    expectTypeOf<Git["checks"]>().parameters.toEqualTypeOf<[ref: string]>();
    expectTypeOf<Git["checks"]>().returns.resolves.toEqualTypeOf<
      Schemas["GitChecks"]
    >();
  });

  it("pins the pull reads, the login and the organisation list", () => {
    expectTypeOf<Git["pulls"]["openForHead"]>().parameters.toEqualTypeOf<
      [branch: string]
    >();
    expectTypeOf<
      Git["pulls"]["openForHead"]
    >().returns.resolves.toEqualTypeOf<Pull | null>();
    expectTypeOf<Git["pulls"]["lastClosedForHead"]>().parameters.toEqualTypeOf<
      [branch: string]
    >();
    expectTypeOf<
      Git["pulls"]["lastClosedForHead"]
    >().returns.resolves.toEqualTypeOf<Pull | null>();
    expectTypeOf<Git["pulls"]["get"]>().parameters.toEqualTypeOf<
      [number: number]
    >();
    expectTypeOf<Git["pulls"]["get"]>().returns.resolves.toEqualTypeOf<Pull>();
    expectTypeOf<Git["login"]>().returns.resolves.toEqualTypeOf<
      string | null
    >();
    expectTypeOf<
      LoreClient["projects"]["organisation"]
    >().returns.resolves.toEqualTypeOf<Schemas["OrganisationRepos"]>();
  });
});

describe("the public types of the git writes", () => {
  type Git = ProjectViews["git"];
  type Change = Parameters<Git["commit"]>[1]["changes"][number];

  it("pins the four kinds of change a commit takes and the pull a patch answers", () => {
    expectTypeOf<{
      path: string;
      mode: "100644" | "100755" | "120000";
      text: string;
    }>().toExtend<Change>();
    expectTypeOf<{
      path: string;
      mode: "100644" | "100755" | "120000";
      base64: string;
    }>().toExtend<Change>();
    expectTypeOf<{
      path: string;
      mode: "160000";
      sha: string;
    }>().toExtend<Change>();
    expectTypeOf<{ path: string; delete: true }>().toExtend<Change>();
    expectTypeOf<Git["pulls"]["update"]>().returns.resolves.toEqualTypeOf<
      Awaited<ReturnType<Git["pulls"]["get"]>>
    >();
  });
});
