import type { Octokit } from "octokit";
import type { IssueEvent } from "./github-port.js";
import { split } from "./platform-github-support.js";

/** Events recorded on the issue (`labeled`, `unlabeled`, `closed`, ...), paginated oldest first (`specs/implementation-loop` FR23). */
export async function listIssueEvents(
  ok: Octokit,
  repo: string,
  number: number,
): Promise<IssueEvent[]> {
  const [owner, name] = split(repo);
  const { issues } = ok.rest;
  const rows = await ok.paginate(issues.listEvents, {
    owner,
    repo: name,
    issue_number: number,
    per_page: 100,
  });

  return rows.map(toIssueEvent);
}

function toIssueEvent(row: {
  event: string;
  label?: { name: string | null };
  created_at: string;
}): IssueEvent {
  const label = row.label?.name ?? undefined;

  return {
    event: row.event,
    ...(label ? { label } : {}),
    createdAt: row.created_at,
  };
}
