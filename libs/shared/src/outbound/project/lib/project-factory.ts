import { enforceTrue } from "../../../lib/enforce.js";
import type { PgPool, DgraphClientPort } from "../../memory-store.js";
import type { ProjectProviders } from "./providers.js";
import type { PipelineRepositories } from "../pipeline/pipeline-repositories.js";
import type { LeasePool } from "../leases/lease-backends.js";
import { Project } from "./project.js";
import {
  floorClient,
  floorClientFrom,
  floorConfigured,
} from "../../floor/floor-client.js";
import { noFloorRuns } from "../runs/runs-no-floor.js";

/** Builds a Project from a repo fullName + two DB connections; Project owns port init (every adapter is constructed here via dynamic import so no heavy dep loads statically). Boot-time composition root, called once per repo. */
export interface ProjectOptions {
  env?: NodeJS.ProcessEnv;
  providers?: ProjectProviders;
}

export async function createProject(
  fullName: string,
  pgPool: PgPool,
  dgraphClient: DgraphClientPort,
  options: ProjectOptions = {},
): Promise<Project> {
  const { env, providers } = resolveProjectOptions(options);
  const ports = new Map<string, unknown>();

  await registerStoredPorts(ports, { pgPool, dgraphClient, providers });
  await registerOutsidePorts(ports, {
    fullName,
    pgPool,
    env,
    providers,
  });
  ports.set("leases", await leasesForEnv(env, pgPool, providers));

  return new Project(fullName, ports, env);
}

/** Normalizes the optional `{ env, providers }` bag callers pass, each field defaulted independently. */
function resolveProjectOptions(options: ProjectOptions): {
  env: NodeJS.ProcessEnv;
  providers: ProjectProviders;
} {
  return {
    env: options.env ?? process.env,
    providers: options.providers ?? {},
  };
}

interface StoredPortDeps {
  pgPool: PgPool;
  dgraphClient: DgraphClientPort;
  providers: ReturnType<typeof resolveProjectOptions>["providers"];
}

/** The ports this deployment's own stores answer: memory, tasks, chunks, plans with their refine asks and stories, runs, knowledge. `pipeline.*` tables are org-wide, so a caller that already built that bundle passes it in and every repo shares those adapters; the fallback keeps tests and bootstrap callers working as before. */
async function registerStoredPorts(
  ports: Map<string, unknown>,
  { pgPool, dgraphClient, providers }: StoredPortDeps,
): Promise<void> {
  const [bridge, store, tasks, chunks, trace] = await storedModules();
  const memory = store.selectMemoryStore({ pgPool });

  ports.set("memory", new bridge.MemoryStoreBridge(memory));
  ports.set("tasks", new tasks.PgTaskStore(pgPool));
  ports.set("chunks", new chunks.PgChunks(pgPool));
  await registerPlanPorts(ports, pgPool);
  ports.set("trace", providers.trace ?? new trace.DgraphTrace(dgraphClient));
  await registerPipelinePorts(ports, pgPool, providers.pipeline);
}

/** Imported together rather than one before each `set`: they are loaded lazily to keep the lean MCP install free of pg/dgraph, and that laziness is about the MODULE graph, not the order the ports go into the map. */
function storedModules() {
  return Promise.all([
    import("../memory/memory-store-bridge.js"),
    import("../../memory-store.js"),
    import("../tasks/task-store-pg.js"),
    import("../chunks/chunks-pg.js"),
    import("../trace/trace-dgraph.js"),
  ]);
}

/** A plan's record, its pending Refine ask and the story saved on it, each a table of Lore's own. */
async function registerPlanPorts(
  ports: Map<string, unknown>,
  pgPool: PgPool,
): Promise<void> {
  const [records, asks, stories] = await Promise.all([
    import("../plans/plan-records-pg.js"),
    import("../plans/refine-asks-pg.js"),
    import("../plans/plan-stories-pg.js"),
  ]);

  ports.set("plans", new records.PgPlanRecords(pgPool));
  ports.set(
    "refineAsks",
    asks.pgRefineAsks(() => pgPool),
  );
  ports.set(
    "planStories",
    stories.pgPlanStories(() => pgPool),
  );
}

/** The `pipeline.*` adapters the Project reads one repository through. A caller that already built the org-wide bundle passes it in so every repo shares those adapters; the per-repo defaults keep tests and bootstrap callers working as before. */
async function registerPipelinePorts(
  ports: Map<string, unknown>,
  pgPool: PgPool,
  pipeline: StoredPortDeps["providers"]["pipeline"],
): Promise<void> {
  const [runs, events, weeks, releases] = await pipelineModules();
  const defaults = {
    assemblyRuns: new runs.PgAssemblyRuns(pgPool),
    changelogWeeks: new weeks.PgChangelogWeeks(pgPool),
    changelogReleases: new releases.PgChangelogReleases(pgPool),
  };

  ports.set("repoEvents", new events.PgRepoEvents(pgPool));

  for (const key of Object.keys(defaults) as Array<keyof typeof defaults>) {
    ports.set(key, fromPipelineOrDefault(pipeline, key, defaults[key]));
  }
}

function pipelineModules() {
  return Promise.all([
    import("../assembly-runs/assembly-runs-pg.js"),
    import("../events/repo-events-pg.js"),
    import("../changelog-weeks/changelog-weeks-pg.js"),
    import("../changelog-releases/changelog-releases-pg.js"),
  ]);
}

interface OutsidePortDeps {
  fullName: string;
  pgPool: PgPool;
  env: NodeJS.ProcessEnv;
  providers: ReturnType<typeof resolveProjectOptions>["providers"];
}

/** The ports that reach OUTSIDE this process: GitHub, git, the test runner. Settings sits here rather than with the stores because it reads the repo through GitHub as well as the database. */
async function registerOutsidePorts(
  ports: Map<string, unknown>,
  { fullName, pgPool, env, providers }: OutsidePortDeps,
): Promise<void> {
  const github = await gitHubPort(env, pgPool, fullName);
  const [settings, knowledge, git, tests] = await outsideModules();

  ports.set("github", github);
  ports.set("pulls", github);
  ports.set("settings", new settings.PgSettings(pgPool, github));
  ports.set("knowledge", new knowledge.PgKnowledge(pgPool));
  ports.set("git", new git.GitCli(env));
  ports.set("tests", new tests.ExecTestRunner());

  await registerLedgerPorts(ports, { fullName, pgPool, env, providers });
}

/** One adapter answers both the read and the write side: fetching a PR and commenting on it go through the same installation token. */
async function gitHubPort(
  env: NodeJS.ProcessEnv,
  pgPool: PgPool,
  fullName: string,
) {
  const { PlatformGitHub } = await import("./platform-github.js");
  const { PgGithubInstallations } =
    await import("../github-installations/github-installations-pg.js");

  return new PlatformGitHub(env, new PgGithubInstallations(pgPool), fullName);
}

/** The adapters that reach outside the process, imported lazily for the same reason the stored ones are. */
function outsideModules() {
  return Promise.all([
    import("../settings/settings-pg.js"),
    import("../knowledge/knowledge-pg.js"),
    import("../workspace/git-cli.js"),
    import("../test-runner/test-runner-exec.js"),
  ]);
}

/** What the platform records about itself: who ran, what it cost, what it audited. */
async function registerLedgerPorts(
  ports: Map<string, unknown>,
  { pgPool, env, providers }: OutsidePortDeps,
): Promise<void> {
  const [audit, usage] = await ledgerModules();

  ports.set("agentDefs", await agentDefsForEnv(env));
  ports.set(
    "runs",
    providers.runs ?? (floorConfigured() ? floorClient() : noFloorRuns),
  );
  ports.set(
    "audit",
    fromPipelineOrDefault(
      providers.pipeline,
      "audit",
      new audit.PgAudit(pgPool),
    ),
  );
  ports.set("usage", new usage.PgUsage(pgPool));
}

/** The self-record adapters, imported lazily for the same reason the stored ones are. */
function ledgerModules() {
  return Promise.all([
    import("../audit/audit-pg.js"),
    import("../usage/usage-pg.js"),
  ]);
}

// Agent definitions port, by environment: the floor is their only store (#3995), so a floor -> FloorAgentDefs, else the API (which reads the floor) -> AgentDefsHttp, else nothing to read: every read is refused.
async function agentDefsForEnv(env: NodeJS.ProcessEnv): Promise<unknown> {
  if (floorConfigured(env)) {
    return floorAgentDefs(env);
  }

  return readOnlyAgentDefs(env);
}

async function floorAgentDefs(env: NodeJS.ProcessEnv): Promise<unknown> {
  const { FloorAgentDefs } = await import("../agents/agent-defs-floor.js");

  return new FloorAgentDefs(floorClientFrom(env).agentDefinitions);
}

async function readOnlyAgentDefs(env: NodeJS.ProcessEnv): Promise<unknown> {
  if (env.LORE_API_URL) {
    const { AgentDefsHttp } = await import("../agents/agent-defs-http.js");

    return new AgentDefsHttp(env.LORE_API_URL, env.LORE_INGEST_TOKEN);
  }
  const { NoFloorAgentDefs } = await import("../agents/agent-defs-no-floor.js");

  return new NoFloorAgentDefs();
}

/** The org-wide pipeline bundle's adapter, when the caller already built one — else a fresh per-repo instance. */
function fromPipelineOrDefault<K extends keyof PipelineRepositories>(
  pipeline: ProjectProviders["pipeline"],
  key: K,
  fallback: PipelineRepositories[K],
): PipelineRepositories[K] {
  return pipeline?.[key] ?? fallback;
}

// Leases: Postgres in cluster mode (LORE_DB_HOST set), file-backed under ~/.lore/leases for the local runner — mirrors the agent's leaseBackendForEnv.
async function leasesForEnv(
  env: NodeJS.ProcessEnv,
  pgPool: PgPool,
  providers: ProjectProviders,
): Promise<unknown> {
  const { DbLeaseBackend, FileLeaseBackend } =
    await import("../leases/lease-backends.js");

  if (env.LORE_DB_HOST) {
    // The real pg pool returns rowCount; PgPool's narrow type omits it.
    return (
      providers.pipeline?.leases ??
      new DbLeaseBackend(pgPool as unknown as LeasePool)
    );
  }
  const os = await import("node:os");
  const path = await import("node:path");

  return new FileLeaseBackend(path.join(os.homedir(), ".lore", "leases"));
}

let registeredProject: Project | null = null;

export function setProject(project: Project): void {
  registeredProject = project;
}

export function project(): Project {
  enforceTrue(
    registeredProject,
    Error,
    "No Project registered — call setProject() during boot",
  );

  return registeredProject;
}
