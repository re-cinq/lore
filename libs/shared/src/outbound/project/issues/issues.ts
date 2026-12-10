import type {
  LinkedPullRequest,
  GitHubPort,
  IssueRef,
  IssueFilter,
  IssueEvent,
  CloseReason,
  IssueEdit,
  PostedComment,
  IssueCommentWithAuthor,
} from "../lib/github-port.js";
import type { IssueComment } from "../pulls/pull-requests-port.js";

/** Value-object sub-facade over GitHubPort (repo-bound); cheap to construct, keeps Project stateless. */
export class IssueCollection {
  constructor(
    private readonly repo: string,
    private readonly github: GitHubPort,
  ) {}

  list(filter?: IssueFilter): Promise<IssueRef[]> {
    return this.github.listIssues(this.repo, filter);
  }

  get(number: number): Promise<IssueRef | null> {
    return this.github.getIssue(this.repo, number);
  }

  /** Every label this repo defines — what an agent's chosen labels are checked against. */
  listLabels(): Promise<string[]> {
    return this.github.listLabels(this.repo);
  }

  create(title: string, body: string, labels?: string[]): Promise<IssueRef> {
    return this.github.createIssue(this.repo, title, body, labels);
  }

  createLabels(
    labels: Array<{ name: string; color?: string; description?: string }>,
  ): Promise<void> {
    return this.github.createLabels(this.repo, labels);
  }

  addSubIssue(parentNumber: number, childNumber: number): Promise<void> {
    return this.github.addSubIssue(this.repo, parentNumber, childNumber);
  }

  update(number: number, edit: IssueEdit): Promise<void> {
    return this.github.updateIssue(this.repo, number, edit);
  }

  comment(number: number, body: string): Promise<PostedComment> {
    return this.github.commentOnIssue(this.repo, number, body);
  }

  /** Every comment, oldest first, the bot's included. */
  everyComment(number: number): Promise<IssueCommentWithAuthor[]> {
    return this.github.listEveryIssueComment(this.repo, number);
  }

  /** True when the login holds admin, write or maintain on the repo. */
  async canWrite(login: string): Promise<boolean> {
    const permission = await this.github.permissionOfLogin(this.repo, login);

    return ["admin", "write", "maintain"].includes(permission);
  }

  listComments(number: number): Promise<IssueComment[]> {
    return this.github.listIssueComments(this.repo, number);
  }

  listEvents(number: number): Promise<IssueEvent[]> {
    return this.github.listIssueEvents(this.repo, number);
  }

  linkedPullRequests(number: number): Promise<LinkedPullRequest[]> {
    return this.github.listLinkedPullRequests(this.repo, number);
  }

  updateComment(id: number, body: string): Promise<void> {
    return this.github.updateIssueComment(this.repo, id, body);
  }

  close(number: number, reason?: CloseReason): Promise<void> {
    return this.github.closeIssue(this.repo, number, reason);
  }

  addLabel(number: number, label: string): Promise<void> {
    return this.github.addIssueLabel(this.repo, number, label);
  }

  removeLabel(number: number, label: string): Promise<void> {
    return this.github.removeIssueLabel(this.repo, number, label);
  }

  getLabels(number: number): Promise<string[]> {
    return this.github.getIssueLabels(this.repo, number);
  }

  openBlockers(number: number): Promise<number[]> {
    return this.github.listOpenBlockers(this.repo, number);
  }
}
