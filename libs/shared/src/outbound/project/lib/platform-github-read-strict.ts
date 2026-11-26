import type { Octokit } from "octokit";
import { fetchFileContent } from "./platform-github-repo-content.js";

/** The file's text at `ref`, or null only when GitHub answers 404; any other failure (a rate limit, a 5xx, a refused token) throws, so a caller never takes an outage for a missing file. */
export async function getFileContentStrict(
  ok: Octokit,
  repo: string,
  path: string,
  ref: string,
): Promise<string | null> {
  try {
    return await fetchFileContent(ok, repo, path, ref);
  } catch (error) {
    return missingOrThrow(error);
  }
}

function missingOrThrow(error: unknown): null {
  if ((error as { status?: number }).status === 404) {
    return null;
  }
  throw error;
}
