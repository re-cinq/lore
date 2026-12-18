// The refusals a line start an outside service asks for can earn, each a problem document with its code as title.
export interface Problem {
  type: "about:blank";
  title: string;
  status: number;
  detail: string;
}

export type Refusal = { code: number; body: Problem };

const STATUS_OF = {
  invalid_body: 400,
  unauthorized: 401,
  repo_not_allowed: 403,
  line_not_allowed: 403,
  issue_closed: 403,
  starter_below_write: 403,
  comment_edited: 403,
  comment_stale: 403,
  comment_not_found: 404,
  repo_not_onboarded: 404,
  issue_not_found: 404,
  run_not_recorded: 409,
  no_floor: 503,
  github_unavailable: 503,
} as const;

type RefusalCode = keyof typeof STATUS_OF;

export function refuse(title: RefusalCode, detail: string): Refusal {
  const status = STATUS_OF[title];

  return { code: status, body: { type: "about:blank", title, status, detail } };
}
