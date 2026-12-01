import type { Octokit } from "octokit";
import type { BranchRule, Mergeability } from "../pulls/pull-requests-port.js";
import { split } from "./platform-github-support.js";

interface RulesetRule {
  type: string;
  parameters?: {
    required_approving_review_count?: number;
    require_code_owner_review?: boolean;
    required_status_checks?: Array<{ context: string }>;
    strict_required_status_checks_policy?: boolean;
    required_review_thread_resolution?: boolean;
  };
}

interface ClassicProtection {
  required_pull_request_reviews?: {
    required_approving_review_count?: number;
    require_code_owner_reviews?: boolean;
  };
  required_status_checks?: {
    strict?: boolean;
    contexts?: string[];
    checks?: Array<{ context: string }>;
  };
}

/** Classic protection's "require conversation resolution before merging". */
interface ClassicConversations {
  required_conversation_resolution?: { enabled?: boolean };
}

/** The branch rule from the rulesets that apply to the branch and its classic protection; classic protection answers 404 when absent and 403 to an App without Administration read (`classicProtectionReadable: false`), and what it would have demanded is then read as not demanded. */
export async function getBranchRule(
  ok: Octokit,
  repo: string,
  branch: string,
): Promise<BranchRule> {
  const [owner, name] = split(repo);
  const where = { owner, repo: name, branch };
  const [rules, classic] = await Promise.all([
    ok.request("GET /repos/{owner}/{repo}/rules/branches/{branch}", where),
    classicProtection(ok, where),
  ]);

  return branchRuleOf(rules.data as RulesetRule[], classic);
}

type ClassicRules = ClassicProtection & ClassicConversations;

interface ClassicRead {
  protection: ClassicRules;
  readable: boolean;
}

const UNREADABLE_PROTECTION: Array<number | undefined> = [403, 404];

async function classicProtection(
  ok: Octokit,
  where: { owner: string; repo: string; branch: string },
): Promise<ClassicRead> {
  try {
    const { data: protection } = await ok.request(
      "GET /repos/{owner}/{repo}/branches/{branch}/protection",
      where,
    );

    return { protection: protection as ClassicRules, readable: true };
  } catch (err) {
    const { status } = err as { status?: number };

    if (UNREADABLE_PROTECTION.includes(status)) {
      return { protection: {}, readable: status !== 403 };
    }
    throw err;
  }
}

function branchRuleOf(rules: RulesetRule[], classic: ClassicRead): BranchRule {
  const demands = [
    ...rules.map((rule) => rulesetDemand(rule.parameters ?? {})),
    classicDemand(classic.protection),
  ];

  return {
    requiredApprovals: Math.max(0, ...demands.map((d) => d.requiredApprovals)),
    codeOwnersReview: demands.some((d) => d.codeOwnersReview),
    requiredChecks: [
      ...new Set(demands.flatMap((d) => d.requiredChecks)),
    ].sort(),
    classicProtectionReadable: classic.readable,
    ...(demands.some((d) => d.requiresUpToDate) && { requiresUpToDate: true }),
    ...(demands.some((d) => d.requiresConversationResolution) && {
      requiresConversationResolution: true,
    }),
  };
}

function rulesetDemand(
  parameters: NonNullable<RulesetRule["parameters"]>,
): BranchRule {
  return {
    requiredApprovals: parameters.required_approving_review_count ?? 0,
    codeOwnersReview: parameters.require_code_owner_review === true,
    requiredChecks: (parameters.required_status_checks ?? []).map(
      (check) => check.context,
    ),
    ...(parameters.strict_required_status_checks_policy === true && {
      requiresUpToDate: true,
    }),
    ...(parameters.required_review_thread_resolution === true && {
      requiresConversationResolution: true,
    }),
  };
}

function classicDemand(classic: ClassicRules): BranchRule {
  const reviews = classic.required_pull_request_reviews ?? {};
  const checks = classic.required_status_checks ?? {};

  return {
    requiredApprovals: reviews.required_approving_review_count ?? 0,
    codeOwnersReview: reviews.require_code_owner_reviews === true,
    requiredChecks: classicRequiredChecks(checks),
    ...(checks.strict === true && { requiresUpToDate: true }),
    ...conversationDemand(classic),
  };
}

function conversationDemand(
  classic: ClassicConversations,
): Pick<BranchRule, "requiresConversationResolution"> {
  const wanted = classic.required_conversation_resolution?.enabled === true;

  return wanted ? { requiresConversationResolution: true } : {};
}

function classicRequiredChecks(
  checks: NonNullable<ClassicProtection["required_status_checks"]>,
): string[] {
  return [
    ...(checks.contexts ?? []),
    ...(checks.checks ?? []).map((check) => check.context),
  ];
}

export async function getMergeability(
  ok: Octokit,
  repo: string,
  number: number,
): Promise<Mergeability> {
  const [owner, name] = split(repo);
  const { pulls } = ok.rest;
  const { data: pr } = await pulls.get({
    owner,
    repo: name,
    pull_number: number,
  });

  return { mergeable: pr.mergeable, state: pr.mergeable_state };
}
