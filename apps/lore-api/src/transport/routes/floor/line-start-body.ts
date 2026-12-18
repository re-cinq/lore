// The body of a line start an outside service asks for, and the reading that turns it into the repository and issue it names.
import { z } from "zod";
import { FloorItemSchema } from "@re-cinq/lore-shared/floor/floor-run-view.js";
import type { StartRun } from "@re-cinq/lore-shared/floor/floor-client.js";
import { parseIssueUrl } from "@re-cinq/lore-shared/floor/floor-items.js";
import { itemsRefusal, ownerNameOf } from "./line-start-items.js";
import { refuse, type Refusal } from "./line-start-problem.js";

/** The floor's `StartRun`, with the repository required: a start names the repository its issue is on. It names no `entry` or `lineHash`: an outside start begins at the line's entry on its latest version. */
export const LineStartBody = z.object({
  repo: z.string().min(1),
  startItems: z.record(z.string(), FloorItemSchema),
});

/** The floor's own fields a caller would use to choose where and on which version the run begins. */
const CHOSEN_START = ["entry", "lineHash"];

type LineStart = z.infer<typeof LineStartBody>;

/** A start whose body has been read: the lowercased `owner/name`, the issue number it names, and the comment on that issue whose author starts it, if the `issue_url` names one. */
export interface AskedStart {
  repo: string;
  issue: number;
  comment: StartingComment | null;
  starting: StartRun;
}

/** A comment an `issue_url` names by its `#issuecomment-<id>` fragment. */
export interface StartingComment {
  id: number;
  url: string;
}

interface NamedIssue {
  repo: string;
  number: number;
  comment: StartingComment | null;
}

/** The one fragment an `issue_url` may carry: GitHub's own link to a comment on the conversation. */
const COMMENT_FRAGMENT = /^issuecomment-([1-9]\d{0,14})$/;

/** Reads the body in order: it parses, names no `entry` or `lineHash`, names no `started_by` in any letter case, names a repository on `host`, every git item names a branch of that repository, every `pr_url`, `repo` or `*_repo` value names that repository, and it carries an `issue_url` value on that same repository. */
export function readStart(body: unknown, host: string): AskedStart | Refusal {
  const parsed = LineStartBody.safeParse(body);

  if (!parsed.success) {
    return refuse(
      "invalid_body",
      "The body must name a repo and start items of kind value, file or git.",
    );
  }

  return choosesStart(body)
    ? refuse(
        "invalid_body",
        "An outside start always begins at the line's entry on its latest version, so the body may not name entry or lineHash.",
      )
    : readItems(parsed.data, host);
}

function choosesStart(body: unknown): boolean {
  return CHOSEN_START.some((field) => Object.hasOwn(body as object, field));
}

function readItems(starting: LineStart, host: string): AskedStart | Refusal {
  return Object.keys(starting.startItems).some(isStartedBy)
    ? refuse(
        "invalid_body",
        "The start items may not name started_by: Lore takes the starter from the issue's author.",
      )
    : readStartItems(starting, host);
}

function readStartItems(
  starting: LineStart,
  host: string,
): AskedStart | Refusal {
  const repo = ownerNameOf(starting.repo, host);

  if (repo === null) {
    return refuse(
      "invalid_body",
      "The repo must name a repository on this GitHub host as <host>/owner/name.",
    );
  }

  return (
    itemsRefusal(starting.startItems, repo, host) ??
    readIssue(starting, repo, host)
  );
}

function isStartedBy(key: string): boolean {
  return key.toLowerCase() === "started_by";
}

function readIssue(
  starting: LineStart,
  repo: string,
  host: string,
): AskedStart | Refusal {
  const issue = issueOf(starting.startItems, host);

  if (issue === null) {
    return refuse(
      "invalid_body",
      "The start items must carry an issue_url value naming an issue or pull request on this GitHub host, or a comment on one by its #issuecomment-<id> link.",
    );
  }

  return issue.repo.toLowerCase() === repo
    ? askedStart(starting, repo, issue)
    : refuse(
        "invalid_body",
        "The issue_url names a repository other than the repo the line starts on.",
      );
}

/** The start as checked, built from its checked fields alone: nothing else the caller sent reaches the floor. */
function askedStart(
  { repo: asked, startItems }: LineStart,
  repo: string,
  { number, comment }: NamedIssue,
): AskedStart {
  return {
    repo,
    issue: number,
    comment,
    starting: { repo: asked, startItems },
  };
}

function issueOf(
  startItems: LineStart["startItems"],
  host: string,
): NamedIssue | null {
  const issueUrl = Object.hasOwn(startItems, "issue_url")
    ? startItems.issue_url
    : null;

  return issueUrl?.kind === "value" ? namedIssueOf(issueUrl.ref, host) : null;
}

/** The issue an `issue_url` names, and the comment its fragment names; any fragment but `#issuecomment-<id>` names nothing. */
export function namedIssueOf(ref: string, host: string): NamedIssue | null {
  const [address, ...fragments] = ref.trim().split("#");
  const issue = parseIssueUrl(address, host);
  const comment = commentOf(fragments, ref.trim());

  return issue && comment !== undefined ? { ...issue, comment } : null;
}

/** Null for an address with no fragment, which names no comment; undefined for a fragment that is no comment link. */
function commentOf(
  fragments: string[],
  url: string,
): StartingComment | null | undefined {
  if (fragments.length === 0) {
    return null;
  }
  const link =
    fragments.length === 1 ? COMMENT_FRAGMENT.exec(fragments[0]) : null;

  return link ? { id: Number(link[1]), url } : undefined;
}
