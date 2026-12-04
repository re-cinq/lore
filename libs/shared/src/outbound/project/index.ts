/** The unified Project facade — pure surface only; adapters are reached by deep import so this barrel stays importable from light runtimes without pulling heavy deps. */

export { Project } from "./lib/project.js";
export { createProject, setProject, project } from "./lib/project-factory.js";
export {
  createStationProject,
  type StationProjectEnv,
} from "./lib/station-http.js";
export type {
  ChunksPort,
  ChunkInsert,
  SpecChunkRow,
  CodeSymbolRow,
  SpecChunkWithIngest,
  TestChunkRange,
  SpecChunkWithEmbedding,
  CodeChunkFull,
  ChunkSummary,
} from "./chunks/chunks-port.js";
export { executionRefusal, assertCanClone } from "./lib/trust.js";

export type {
  GitHubPort,
  IssueRef,
  IssueFilter,
  IssueState,
  IssueEvent,
  GitHubReleasePort,
  ReleaseInput,
  ReleaseEdit,
  ReleaseRecord,
} from "./lib/github-port.js";
export { IssueCollection } from "./issues/issues.js";
export { RepoFiles } from "./repo/repo-files.js";
export { RepoWebhook } from "./webhook/repo-webhook.js";

export type {
  PullRequestsPort,
  PullRef,
  PRReviewEvent,
  MergeMethod,
  ReviewThread,
  ReviewThreadComment,
  PullFileChange,
} from "./pulls/pull-requests-port.js";
export { PullRequests } from "./pulls/pull-requests.js";
export { findThreadForComment } from "./pulls/review-threads.js";

export type { SettingsPort } from "./settings/settings-port.js";
export { Settings } from "./settings/settings.js";

export type {
  MemoryPort,
  MemoryRecord,
  MemoryWriteResult,
} from "./memory/memory-port.js";
export { Memory } from "./memory/memory.js";

export type { TaskStorePort, TaskAction } from "./tasks/task-store-port.js";
export { TaskList } from "./tasks/task-list.js";
export { Task } from "./tasks/task.js";

export type {
  AssemblyRunsPort,
  AssemblyRunStartInput,
  StationRunStartInput,
  AssemblyRunRecord,
} from "./assembly-runs/assembly-runs-port.js";
export { AssemblyRuns } from "./assembly-runs/assembly-runs.js";

export type {
  AgentRunEventsRepository,
  AgentRunEventRow,
  AgentRunEventInsert,
  AgentRunEventNodeRef,
  AgentRunEventType,
} from "./agent-run-events/agent-run-events-port.js";

export type {
  TestReportsRepository,
  TestReportRow,
  NewTestReport,
  ReportedTest,
} from "./test-reports/test-reports-port.js";

export type { TaskEventsRepository } from "./task-events/task-events-port.js";

export { compareTurnIdAscending } from "./agent-run-turns/agent-run-turns-port.js";
export type {
  AgentRunTurnsRepository,
  AgentRunTurnRow,
  AgentRunTurnInsert,
  AgentRunTurnNodeRef,
} from "./agent-run-turns/agent-run-turns-port.js";

// Type only — the Pg composition stays off the barrel so the light runtimes never take on `pg`.
export type { PipelineRepositories } from "./pipeline/pipeline-repositories.js";

export type {
  KnowledgePort,
  SessionActivity,
  AssembledContext,
  DocRef,
} from "./knowledge/knowledge-port.js";
export { KnowledgeView } from "./knowledge/knowledge.js";
export {
  queryLiveGraph,
  type LiveGraphResult,
} from "./knowledge/live-graph.js";

export type {
  TestRunnerPort,
  TestRunReport,
} from "./test-runner/test-runner-port.js";
export { TestSuite } from "./test-runner/test-suite.js";

export { AgentDefs, AgentDefsWriter } from "./agents/agent-defs.js";
export type {
  AgentDefinition,
  AgentDefinitionInput,
  AgentDefsReadPort,
  AgentDefsWritePort,
} from "./agents/agent-defs-port.js";
export { resolveAgentConfig } from "./agents/agent-defs-port.js";
export type { ProjectProviders } from "./lib/providers.js";

export type { GitPort, CloneOpts } from "./workspace/git-port.js";
export { Workspace } from "./workspace/workspace.js";
export type {
  MirrorPushPort,
  MirrorPushRequest,
  MirrorPushOutcome,
} from "./workspace/mirror-push-port.js";
