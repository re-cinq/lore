import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { selectPruneCandidates } from "@re-cinq/lore-shared";
import { graphless, type IngestDeltaDeps } from "./ingest-delta-deps.js";
import { ledgerVanished } from "./ingest-ledger-prune.js";
import {
  tombstoneAtHead,
  tombstonesAtHead,
  type GuardedTombstone,
} from "../../../work/utopia/head-guard.js";
import { mirrorQuietly } from "../../../work/utopia/mirror-quietly.js";

/** The part of a delta body a file kind (specs, adrs, code) reads. */
export interface DocDelta {
  kind: string;
  commit: string;
  files?: Array<{ path: string; content: string }>;
  deleted?: string[];
  present?: string[];
  tracked?: string[];
  force?: boolean;
  seq?: number;
  total?: number;
}

/** Project a doc delta's files, then delete what it names as deleted and what a full ingest no longer names at all. */
export async function applyDocDelta(
  deps: IngestDeltaDeps,
  repo: string,
  delta: DocDelta,
): Promise<{ projected: number; deleted: number; mirrored: boolean }> {
  const started = Date.now();
  const { projected, gone } = await projectAndPrune(deps, repo, delta);
  const projectedAt = Date.now();
  const watched = watchedMirrors(deps);

  await mirrorDelta(watched.deps, repo, delta, gone);
  const mirroringMs = Date.now() - projectedAt;
  const projectingMs = projectedAt - started;

  console.log(chunkLine(repo, delta, { projected, projectingMs, mirroringMs }));
  const mirrored = !watched.failed();

  return { projected, deleted: gone.paths.length, mirrored };
}

/** The deps with each push and tombstone to Utopia watched, and whether one of them threw: {@link mirrorQuietly} logs and swallows a failed mirror, so the ingest succeeds, but the route must know it to start no probe marker behind it. */
function watchedMirrors(deps: IngestDeltaDeps): {
  deps: IngestDeltaDeps;
  failed: () => boolean;
} {
  const { watch, failed } = failureWatch();

  return {
    deps: {
      ...deps,
      mirrorDoc: watch(deps.mirrorDoc),
      unmirrorDoc: watch(deps.unmirrorDoc),
      mirrorCode: watch(deps.mirrorCode),
      unmirrorCode: watch(deps.unmirrorCode),
    },
    failed,
  };
}

/** Wraps a send so its failure is remembered and still thrown. */
function failureWatch() {
  let failed = false;
  const watch =
    <A extends unknown[]>(send: (...args: A) => Promise<void>) =>
    async (...args: A): Promise<void> => {
      try {
        await send(...args);
      } catch (failure) {
        failed = true;
        throw failure;
      }
    };

  return { watch, failed: () => failed };
}

async function projectAndPrune(
  deps: IngestDeltaDeps,
  repo: string,
  delta: DocDelta,
): Promise<{ projected: number; gone: Gone }> {
  const { project, remove, list } = docFunctions(deps, delta.kind);
  const projected = await projectFiles(project, repo, delta);
  const guarded = graphless(deps)
    ? await ledgerVanished(deps, repo, delta)
    : null;
  const vanished = guarded ?? (await vanishedDocs(list, repo, delta));
  const paths = [...(delta.deleted ?? []), ...vanished];

  await removeDocs(remove, repo, paths);

  return { projected, gone: { paths, guarded: new Set(guarded) } };
}

/** The paths a delta takes away, and among them the ones the ledger prune found, whose tombstones wait on the default branch's head. */
interface Gone {
  paths: string[];
  guarded: Set<string>;
}

/** Where one chunk's time went: a successful one is otherwise silent, so a slow ingest could not say which part was slow. */
function chunkLine(
  repo: string,
  { kind, commit, seq = 1, total = 1, files = [] }: DocDelta,
  spent: { projected: number; projectingMs: number; mirroringMs: number },
): string {
  const seconds = (ms: number) => Math.round(ms / 1000);

  return `[ingest-delta] ${kind} ${repo}@${commit.slice(0, 9)} chunk ${seq}/${total}: projected ${spent.projected} of ${files.length} files in ${seconds(spent.projectingMs)}s, mirrored in ${seconds(spent.mirroringMs)}s`;
}

const MIRRORED_KINDS: Partial<Record<string, "spec" | "adr">> = {
  specs: "spec",
  adrs: "adr",
};

/** After the graph has the delta, Utopia gets the same documents and source files (see {@link mirrorQuietly}). */
async function mirrorDelta(
  deps: IngestDeltaDeps,
  repo: string,
  delta: DocDelta,
  gone: Gone,
): Promise<void> {
  if (delta.kind === "code") {
    return mirrorCodeDelta(deps, repo, delta, gone);
  }
  const kind = MIRRORED_KINDS[delta.kind];

  if (kind) {
    await mirrorDocs(deps, repo, { ...delta, kind }, gone);
  }
}

async function mirrorDocs(
  deps: IngestDeltaDeps,
  repo: string,
  delta: DocDelta & { kind: "spec" | "adr" },
  gone: Gone,
): Promise<void> {
  for (const file of delta.files ?? []) {
    await mirrorQuietly(repo, file.path, () =>
      deps.mirrorDoc(repo, { ...file, kind: delta.kind, commit: delta.commit }),
    );
  }

  for (const path of gone.paths) {
    await mirrorQuietly(repo, path, () =>
      gone.guarded.has(path)
        ? tombstoneAtHead(deps, repo, guardedDoc(deps, repo, path, delta.kind))
        : deps.unmirrorDoc(repo, path),
    );
  }
}

function guardedDoc(
  deps: IngestDeltaDeps,
  repo: string,
  path: string,
  kind: "spec" | "adr",
) {
  return {
    path,
    tombstone: () => deps.unmirrorDoc(repo, path),
    restore: (content: string, commit: string) =>
      deps.mirrorDoc(repo, { path, content, kind, commit }),
  };
}

/** A code delta's files go as one push, so its items travel four at a time across files; its deleted files are tombstoned together, and each file the ledger prune found on its own, guarded by the head. */
async function mirrorCodeDelta(
  deps: IngestDeltaDeps,
  repo: string,
  delta: DocDelta,
  gone: Gone,
): Promise<void> {
  const files = delta.files ?? [];

  if (files.length > 0) {
    await mirrorQuietly(repo, `code at ${delta.commit}`, () =>
      deps.mirrorCode(repo, { files }),
    );
  }
  await tombstoneCode(deps, repo, gone);
}

async function tombstoneCode(
  deps: IngestDeltaDeps,
  repo: string,
  gone: Gone,
): Promise<void> {
  const named = gone.paths.filter((path) => !gone.guarded.has(path));

  if (named.length > 0) {
    await mirrorQuietly(repo, named.join(", "), () =>
      deps.unmirrorCode(repo, named),
    );
  }
  await tombstonesAtHead(
    deps,
    repo,
    [...gone.guarded].map(guardedCode(deps, repo)),
  );
}

function guardedCode(deps: IngestDeltaDeps, repo: string) {
  return (path: string): GuardedTombstone => ({
    path,
    tombstone: () => deps.unmirrorCode(repo, [path]),
    restore: (content) => deps.mirrorCode(repo, { files: [{ path, content }] }),
  });
}

interface DocFunctions {
  project: IngestDeltaDeps["projectSpec"];
  remove: IngestDeltaDeps["deleteSpec"];
  list: IngestDeltaDeps["listSpecs"];
}

function docFunctions(deps: IngestDeltaDeps, kind: string): DocFunctions {
  const byKind: Record<string, DocFunctions> = {
    specs: {
      project: deps.projectSpec,
      remove: deps.deleteSpec,
      list: deps.listSpecs,
    },
    adrs: {
      project: deps.projectAdr,
      remove: deps.deleteAdr,
      list: deps.listAdrs,
    },
    code: {
      project: deps.projectCode,
      remove: deps.deleteCode,
      list: deps.listCode,
    },
  };

  return byKind[kind];
}

/** SEQUENTIAL on purpose: every projection upserts the shared Repo node, so concurrent ones abort each other's Dgraph transactions. */
async function projectFiles(
  project: IngestDeltaDeps["projectSpec"],
  repo: string,
  delta: DocDelta,
): Promise<number> {
  let projected = 0;
  const failedFiles: string[] = [];

  for (const file of delta.files ?? []) {
    const result = await projectOneFile(project, repo, file, delta);

    if (result === null) {
      failedFiles.push(file.path);
      continue;
    }
    projected += result ? 1 : 0;
  }
  const failMsg = `${failedFiles.length} file(s) failed to project: ${failedFiles.join(", ")}`;

  enforceTrue(failedFiles.length === 0, Error, failMsg);

  return projected;
}

/** Projects one file; returns projected boolean or null on failure (logs the error). */
async function projectOneFile(
  project: IngestDeltaDeps["projectSpec"],
  repo: string,
  file: { path: string; content: string },
  delta: DocDelta,
): Promise<boolean | null> {
  try {
    const outcome = await project(repo, file.path, file.content, {
      force: delta.force ?? false,
      commit: delta.commit,
    });

    return outcome.projected;
  } catch (err) {
    console.error(
      `[ingest-delta] ${delta.kind} ${repo} :: ${file.path} failed to project: ${errorReason(err)}`,
    );

    return null;
  }
}

function errorReason(err: unknown): string {
  return err instanceof Error ? (err.stack ?? err.message) : String(err);
}

/** The graph docs a full ingest no longer names. The shared fuse refuses a set that looks like a bad tree read (more than 2 docs AND more than half of what the graph holds) unless the delta is forced, and a refusal prunes nothing rather than failing an ingest whose files did land. */
async function vanishedDocs(
  list: IngestDeltaDeps["listSpecs"],
  repo: string,
  delta: DocDelta,
): Promise<string[]> {
  if (!delta.present?.length) {
    return [];
  }
  const selection = selectPruneCandidates(
    await list(repo),
    delta.present,
    () => true,
    delta.force ? "forced" : "guarded",
  );

  if (selection.outcome === "ok") {
    return selection.candidates;
  }
  console.warn(`[ingest-delta] ${delta.kind} ${repo}: ${refusalOf(selection)}`);

  return [];
}

function refusalOf(refused: {
  candidateCount: number;
  inScopeDocCount: number;
}): string {
  return `refusing to prune ${refused.candidateCount} of ${refused.inScopeDocCount} graph docs absent from the posted tree — re-run forced if they are really gone`;
}

/** One at a time, like the projections: every subtree delete rewrites the shared Repo node's edges. */
async function removeDocs(
  remove: IngestDeltaDeps["deleteSpec"],
  repo: string,
  paths: string[],
): Promise<void> {
  for (const path of paths) {
    await remove(repo, path);
  }
}
