import type { Octokit } from "octokit";
import type { IssueRef } from "./github-port.js";
import { readIssue } from "./platform-github-issues.js";
import { split } from "./platform-github-support.js";

interface FileAt {
  owner: string;
  name: string;
  path: string;
  ref: string;
}

/** The file's text at `ref`, or null only when GitHub answers 404 or the path is no file; any other failure (a rate limit, a 5xx, a refused token) throws, so a caller never takes an outage for a missing file. An empty file is `""`, and a file above GitHub's 1 MB inline limit is read again raw at the same ref, so neither reads as missing. */
export async function getFileContentStrict(
  ok: Octokit,
  repo: string,
  path: string,
  ref: string,
): Promise<string | null> {
  const [owner, name] = split(repo);

  try {
    return await fileText(ok, { owner, name, path, ref });
  } catch (error) {
    return missingOrThrow(error);
  }
}

/** Asked for with the `object` media type, which GitHub answers for a file of any size up to 100 MB, where the default JSON type fails above 1 MB. */
async function fileText(ok: Octokit, file: FileAt): Promise<string | null> {
  const { repos } = ok.rest;
  const { data: content } = await repos.getContent({
    owner: file.owner,
    repo: file.name,
    path: file.path,
    ref: file.ref,
    mediaType: { format: "object" },
  });

  if (Array.isArray(content) || content.type !== "file") {
    return null;
  }

  return inlineText(content) ?? rawText(ok, file);
}

/** The inline base64 text, `""` for an empty file; undefined when GitHub left the text out, as it does above 1 MB. */
function inlineText(content: {
  size: number;
  content?: string;
}): string | undefined {
  if (content.size === 0) {
    return "";
  }

  return content.content
    ? Buffer.from(content.content, "base64").toString("utf-8")
    : undefined;
}

async function rawText(ok: Octokit, file: FileAt): Promise<string> {
  const { repos } = ok.rest;
  const { data: raw } = await repos.getContent({
    owner: file.owner,
    repo: file.name,
    path: file.path,
    ref: file.ref,
    mediaType: { format: "raw" },
  });

  return utf8Of(raw);
}

/** The raw answer as text: GitHub can send it as `application/octet-stream`, which Octokit hands over as bytes rather than a string. */
function utf8Of(raw: unknown): string {
  return typeof raw === "string"
    ? raw
    : new TextDecoder("utf-8").decode(raw as ArrayBuffer | ArrayBufferView);
}

/** The issue or pull request, or null only when GitHub answers 404 or 410 (there is none, or it was deleted); any other failure (a refused App, a rate limit, a 5xx, no answer at all) throws, so a caller can tell an outage from a missing issue. `getIssue` answers null to all of them. */
export async function getIssueStrict(
  ok: Octokit,
  repo: string,
  number: number,
): Promise<IssueRef | null> {
  return readIssue(ok, repo, number).catch((error: unknown) =>
    missingOrThrow(error, ISSUE_MISSING),
  );
}

const FILE_MISSING = new Set([404]);
const ISSUE_MISSING = new Set([404, 410]);

function missingOrThrow(
  error: unknown,
  missing: ReadonlySet<number> = FILE_MISSING,
): null {
  if (missing.has((error as { status?: number }).status ?? 0)) {
    return null;
  }
  throw error;
}
