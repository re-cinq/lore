import { enforceTrue } from "../../../lib/enforce.js";
import { ChunkStore } from "../chunks/chunks.js";
import { IssueCollection } from "../issues/issues.js";
import { RepoFiles } from "../repo/repo-files.js";
import { RepoWebhook } from "../webhook/repo-webhook.js";
import { PullRequests } from "../pulls/pull-requests.js";
import { Loops } from "../loops/loops.js";
import { Plans } from "../plans/plans.js";
import { Settings } from "../settings/settings.js";
import { Memory } from "../memory/memory.js";
import { TaskList } from "../tasks/task-list.js";
import { AssemblyRuns } from "../assembly-runs/assembly-runs.js";
import { KnowledgeView } from "../knowledge/knowledge.js";
import { TestSuite } from "../test-runner/test-suite.js";
import { TraceView } from "../trace/trace.js";
import { AgentDefs, AgentDefsWriter } from "../agents/agent-defs.js";
import { Workspace } from "../workspace/workspace.js";
import { FloorRuns } from "../runs/runs.js";
import { AgentActivity } from "../agents/agent-activity.js";

import { Audit } from "../audit/audit.js";
import { RepoEvents } from "../events/repo-events.js";
import { Changelog } from "../changelog/changelog.js";

import { assertCanClone } from "./trust.js";

import type { GitHubPort } from "./github-port.js";
import type { PullRequestsPort } from "../pulls/pull-requests-port.js";
import type { SettingsPort } from "../settings/settings-port.js";
import type { MemoryPort } from "../memory/memory-port.js";
import type { TaskStorePort } from "../tasks/task-store-port.js";
import type { AssemblyRunsPort } from "../assembly-runs/assembly-runs-port.js";
import type { KnowledgePort } from "../knowledge/knowledge-port.js";
import type { TestRunnerPort } from "../test-runner/test-runner-port.js";
import type { TracePort } from "../trace/trace-port.js";
import type {
  AgentDefsReadPort,
  AgentDefsWritePort,
} from "../agents/agent-defs-port.js";
import type { GitPort } from "../workspace/git-port.js";
import type { LeaseBackend } from "../leases/lease-backends.js";
import type { AuditPort } from "../audit/audit-port.js";
import type { UsagePort } from "../usage/usage-port.js";
import type { ChunksPort } from "../chunks/chunks-port.js";
import type { RepoEventsPort } from "../events/repo-events-port.js";
import type { ChangelogWeeksPort } from "../changelog-weeks/changelog-weeks-port.js";
import type { ChangelogReleasesPort } from "../changelog-releases/changelog-releases-port.js";
import type { RunsPort } from "../runs/runs-port.js";
import { planFloorOf } from "../plans/plan-floor.js";
import type { PlanStories } from "../plans/plan-stories.js";
import type { RefineAsks } from "../plans/refine-asks.js";
import type { PlanRecords } from "../plans/plan-records-port.js";

/** The unified internal API, built by createProject; a sub-facade for an un-wired port throws a clear error. Writes never live here — they live on the Workspace returned by cache(). */
export class Project {
  constructor(
    readonly fullName: string,
    private readonly ports: ReadonlyMap<string, unknown>,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  get issues(): IssueCollection {
    return new IssueCollection(this.fullName, this.port<GitHubPort>("github"));
  }

  get repo(): RepoFiles {
    return new RepoFiles(this.fullName, this.port<GitHubPort>("github"));
  }

  get webhook(): RepoWebhook {
    return new RepoWebhook(this.fullName, this.port<GitHubPort>("github"));
  }

  get pulls(): PullRequests {
    return new PullRequests(
      this.fullName,
      this.port<PullRequestsPort>("pulls"),
    );
  }

  /** The code host is reached only when a switch seeds labels, so reading a loop's sections needs no GitHub. */
  get loops(): Loops {
    return new Loops(this.fullName, {
      settings: this.port<SettingsPort>("settings"),
      runs: this.runs,
      issues: { createLabels: (labels) => this.issues.createLabels(labels) },
    });
  }

  /** The repository's plans, each one's planning run on the floor, and the verbs of its planning line. */
  get plans(): Plans {
    return new Plans(this.fullName, {
      records: this.port<PlanRecords>("plans"),
      floor: planFloorOf(this.port<RunsPort>("runs"), async () => this.runs),
      refineAsks: this.port<RefineAsks>("refineAsks"),
      stories: this.port<PlanStories>("planStories"),
    });
  }

  get settings(): Settings {
    return new Settings(this.fullName, this.port<SettingsPort>("settings"));
  }

  get memory(): Memory {
    return new Memory(this.fullName, this.port<MemoryPort>("memory"));
  }

  get tasks(): TaskList {
    return new TaskList(this.fullName, this.port<TaskStorePort>("tasks"));
  }

  /** First-class assembly line runs (pipeline.assembly_runs); start() fires the assembly_line.start event. */
  get assemblyRuns(): AssemblyRuns {
    return new AssemblyRuns(
      this.fullName,
      this.port<AssemblyRunsPort>("assemblyRuns"),
    );
  }

  /** The repository's runs on the external floor. */
  get runs(): FloorRuns {
    return new FloorRuns(this.fullName, this.port<RunsPort>("runs"));
  }

  /** What the agent definitions did on the floor for this repository: its runs' costs, grouped by station. */
  get agentActivity(): AgentActivity {
    const runs = this.runs;

    return new AgentActivity((filter) => runs.costs(filter, "station"));
  }

  get knowledge(): KnowledgeView {
    return new KnowledgeView(
      this.fullName,
      this.port<KnowledgePort>("knowledge"),
    );
  }

  get tests(): TestSuite {
    return new TestSuite(this.port<TestRunnerPort>("tests"), this.env);
  }

  get trace(): TraceView {
    return new TraceView(this.fullName, this.port<TracePort>("trace"));
  }

  /** Vector-store chunk reads for detection runs (repo's resolved schema). */
  get chunks(): ChunkStore {
    return new ChunkStore(this.fullName, this.port<ChunksPort>("chunks"));
  }

  /** Agent *definitions* — the stored config CRUD (model/timeout/prompt/image). */
  get agentDefs(): AgentDefs {
    return new AgentDefs(
      this.fullName,
      this.port<AgentDefsReadPort>("agentDefs"),
      this.ports.get("settings") as SettingsPort | undefined,
    );
  }

  get agentDefsWriter(): AgentDefsWriter {
    return new AgentDefsWriter(
      this.fullName,
      this.port<AgentDefsWritePort>("agentDefs"),
      this.ports.get("settings") as SettingsPort | undefined,
    );
  }

  /** Branch-lease coordination (supervisor pod ownership). */
  get leases(): LeaseBackend {
    return this.port<LeaseBackend>("leases");
  }

  /** Append-only audit trail (lease takeovers, auto-merge decisions). */
  get audit(): Audit {
    return new Audit(this.fullName, this.port<AuditPort>("audit"));
  }

  /** LLM-call accounting (pipeline.llm_calls). */
  get usage(): UsagePort {
    return this.port<UsagePort>("usage");
  }

  /** The repository's bus events (pipeline.events). */
  get events(): RepoEvents {
    return new RepoEvents(
      this.fullName,
      this.port<RepoEventsPort>("repoEvents"),
    );
  }

  /** The repository's stored changelog weeks and releases. */
  get changelog(): Changelog {
    return new Changelog(this.fullName, {
      weeks: this.port<ChangelogWeeksPort>("changelogWeeks"),
      releases: this.port<ChangelogReleasesPort>("changelogReleases"),
    });
  }

  /** Clone the repo to a cache dir and return a Workspace for writes; refuses on the shared server — writes require a trusted sandbox. */
  async cache(path: string): Promise<Workspace> {
    assertCanClone(this.env);
    const git = this.port<GitPort>("git");

    await git.clone(this.fullName, path);

    return new Workspace(
      this.fullName,
      path,
      git,
      this.port<PullRequestsPort>("pulls"),
    );
  }

  private port<T>(name: string): T {
    const built = this.ports.get(name);

    enforceTrue(
      built !== undefined,
      Error,
      `Project port "${name}" is not wired yet (pending its live adapter)`,
    );

    return built as T;
  }
}
