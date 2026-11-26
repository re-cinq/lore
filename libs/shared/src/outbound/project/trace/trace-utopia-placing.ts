// What places a derived document's links beyond its text, read for the Utopia trace adapter: the definitions its hashed code links cite, and the spec as it stood at each commit a test report's anchors into it were counted at, where each `path#ordinal` anchor names its statement, never in the spec as it stands.

import {
  anchorCommitsOn,
  hashedCodeLinkPaths,
  type LinkedDefinitions,
  type ReportedRun,
  type SpecsAt,
} from "../../../domain/utopia/docs/mirrored-links.js";
import type { MirroredDocument } from "../../../domain/utopia/docs/mirrored-trace-document.js";
import { createGate } from "../../../lib/concurrency/gate.js";
import type { UtopiaCodeGraph } from "./utopia-code-graph.js";

/** How many GitHub reads of specs one call of the trace port has in flight at most, however many documents it derives. */
export const SPEC_READ_LIMIT = 4;

/** A repo's file as it stood at a commit: null only when the commit holds no such file; a failed read (a rate limit, a 5xx) throws, so an outage never drops a test's links. */
export type SpecAtCommit = (
  repo: string,
  path: string,
  commit: string,
) => Promise<string | null>;

/** One call's reads of `repo`'s specs at a commit, passed through one gate of {@link SPEC_READ_LIMIT}. */
export function gatedSpecReads(
  repo: string,
  read: SpecAtCommit,
): Placing["specAt"] {
  const gate = createGate(SPEC_READ_LIMIT);

  return (path, commit) => gate(() => read(repo, path, commit));
}

/** What a document is placed by: the mirror's code, none before its test-coverage source exists, the default branch's newest report, and the spec at a commit. */
interface Placing {
  code: UtopiaCodeGraph | null;
  run: ReportedRun | undefined;
  specAt(path: string, commit: string): Promise<string | null>;
}

/** The definitions a document's hashed code links cite and the spec at each commit its report's anchors were counted at, read side by side. */
export async function placingOf(
  placing: Placing,
  path: string,
  file: string,
): Promise<Pick<MirroredDocument, "definitions" | "specsAt">> {
  const [definitions, specsAt] = await Promise.all([
    linkedDefinitions(placing.code, path, file),
    anchoredSpecsOf(
      (commit) => placing.specAt(path, commit),
      path,
      placing.run,
    ),
  ]);

  return { definitions, specsAt };
}

/** The definitions of the files the document's hashed code links cite, none without the mirror's code. */
async function linkedDefinitions(
  code: UtopiaCodeGraph | null,
  path: string,
  file: string,
): Promise<LinkedDefinitions> {
  if (!code) {
    return new Map();
  }
  const read = await Promise.all(
    hashedCodeLinkPaths(path, file).map(
      async (linked) => [linked, await code.definitions(linked)] as const,
    ),
  );

  return new Map(read);
}

/** Only a commit SHA is read, never a branch or tag that moves, as the push reads a report's specs. */
const COMMIT_SHA = /^[0-9a-f]{7,40}$/;

/** The spec at every commit the run's anchors into it were counted at, each read once; a commit that is no SHA, or that holds no such spec, is left out, so its anchors link nothing. */
async function anchoredSpecsOf(
  read: (commit: string) => Promise<string | null>,
  path: string,
  run: ReportedRun | undefined,
): Promise<SpecsAt> {
  const commits = anchorCommitsOn(path, run).filter((commit) =>
    COMMIT_SHA.test(commit),
  );
  const versions = await Promise.all(
    commits.map(async (commit) => [commit, await read(commit)] as const),
  );

  return new Map(
    versions.flatMap(([commit, markdown]) =>
      markdown === null ? [] : [[commit, markdown] as const],
    ),
  );
}
