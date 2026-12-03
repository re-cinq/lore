// A spec tickets run's subject key: built when a merge of a spec starts its run, and read back by the Loops tab to name the run's spec.

/** One run per merged revision of a spec: two merges of the same spec before the first run ends each get their own. */
export function specTicketsKey(
  repo: string,
  specPath: string,
  mergeCommitSha: string,
): string {
  return `${repo}:${specPath}@${mergeCommitSha}`;
}

/** The spec a run's subject key names, `widgets` for `…specs/widgets/spec.md@…`, or null for a key that names none. */
export function specNameOfRunKey(subjectKey: string | null): string | null {
  return /specs\/([^/]+)\/spec\.md@/.exec(subjectKey ?? "")?.[1] ?? null;
}
