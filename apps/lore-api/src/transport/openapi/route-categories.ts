// The OpenAPI sidebar's tag taxonomy: display-ordered categories plus the path→category rules.

/** Sidebar categories in display order; drift guard asserts every operation lands in real category. */
export const CATEGORY_ORDER: Array<{ name: string; description: string }> = [
  { name: "Context", description: "Context assembly and the knowledge graph." },
  {
    name: "Memory",
    description: "Agent memory: entries, episodes, and session summaries.",
  },
  {
    name: "Tasks",
    description: "Pipeline task lifecycle, timelines, and logs.",
  },
  {
    name: "Repositories",
    description: "Onboarded repositories and their status.",
  },
  {
    name: "Plans",
    description: "Plans written together with the planning agent (ADR-047).",
  },
  { name: "Agents", description: "Per-repo agent definitions." },
  {
    name: "Packs",
    description: "The client's pack repo and its sync (specs/client-packs).",
  },
  { name: "Ingestion", description: "Content and graph ingestion." },
  {
    name: "Traceability",
    description: "Spec-traceability queries and change impact.",
  },
  {
    name: "Webhooks",
    description: "Inbound webhooks and per-repo webhook configuration.",
  },
  {
    name: "Analytics",
    description: "Usage, org-wide pipeline analytics, and agent statistics.",
  },
  {
    name: "Tokens",
    description:
      "Scoped API token management, and the web sign-in that mints a person's session token.",
  },
  {
    name: "Inbox",
    description: "Per-person inbox items and their read/handled state.",
  },
  { name: "Meta", description: "The OpenAPI document and its reference UI." },
];

const UNCATEGORIZED = "Other";

/** Path→category rules, first match wins; ordered specific → general. */
const TAG_RULES: Array<[RegExp, string]> = [
  [/^\/api\/(openapi\.json|docs)$/, "Meta"],
  [/^\/api\/(context|search-context|graph|chunks|chunk-types)\b/, "Context"],
  [
    /^\/api\/(memory|memories|memory-search|memory-audit|episode|episodes|pools|graph-browse|session-summary)\b/,
    "Memory",
  ],
  [
    /^\/api\/(task|tasks|task-logs|task-stats|repo-tasks|agent-activity|audit-log|job-run-logs|task-groups|assembly-lines|assembly-runs|floor-runs)\b/,
    "Tasks",
  ],
  [
    /^\/api\/(usage|analytics|analytics-overview|spend|agent-stats|memory-audit|events|job-runs)\b/,
    "Analytics",
  ],
  // Platform health (model access status) tagged analytics: same audience, same question.
  [/^\/api\/platform\//, "Analytics"],
  // Which build each Lore part runs: the same audience asks it.
  [/^\/api\/(version|versions|service-versions|release)$/, "Analytics"],
  // The repositories Lore's App is installed on, onboarded or not.
  [/^\/api\/github\/repositories$/, "Repositories"],
  [/\/plans\b/, "Plans"],
  [/\/agent-definitions\b/, "Agents"],
  [/^\/api\/pack\b/, "Packs"],
  [/\/skill-definitions\b/, "Agents"],
  // The floor asks for a git credential on a pod's behalf: the GitHub App's, so it sits with the repositories.
  [/^\/api\/floor\/git-credential$/, "Repositories"],
  // An outside station service starting a line is a run started, the same as any other.
  [/^\/api\/floor\/assembly-lines\//, "Tasks"],
  // A review started by hand is a run started, the same as any other.
  [/^\/api\/review\/start$/, "Tasks"],
  [/\/(trace|impact)\b/, "Traceability"],
  // The test links a spec carries are the traceability graph's validated-by edges, read before they are ingested.
  [/^\/api\/spec-links\b/, "Traceability"],
  [/\/ingest/, "Ingestion"],
  [/^\/api\/embeddings$/, "Ingestion"],
  [/\/events\/\{id\}\/payload$/, "Ingestion"],
  [/\/webhook/, "Webhooks"],
  [/^\/api\/(tokens|auth|oauth|shared-token)\b/, "Tokens"],
  // Connecting GitHub decides which orgs' repos Lore can serve.
  [/^\/api\/github\/installations\b/, "Repositories"],
  [/^\/api\/github\/app-health$/, "Repositories"],
  [/^\/api\/(repos|repo-status|pr-status|onboard|settings)\b/, "Repositories"],
  // The org's memories and episodes, mirrored into its Utopia base.
  [/^\/api\/utopia\/memory$/, "Memory"],
  // Who can read the knowledge bases Lore set up for its repositories.
  [/^\/api\/utopia\/bases\b/, "Repositories"],
  // The issues of every onboarded repository the caller reads, one search.
  [/^\/api\/issues$/, "Repositories"],
  [/^\/api\/inbox\b/, "Inbox"],
  // The move of each onboarded repository off the shared token, read by an administrator.
  [/^\/api\/admin\/repository-moves$/, "Repositories"],
];

/** The sidebar category for a normalized path. */
export function tagFor(normPath: string): string {
  for (const [re, tag] of TAG_RULES) {
    if (re.test(normPath)) {
      return tag;
    }
  }

  return UNCATEGORIZED;
}
