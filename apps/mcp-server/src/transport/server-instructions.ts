/** What a client is told at the handshake, by how the gateway runs: a laptop also learns of the pairing sign-in, and a person's client only of tools the people gateway offers (specs/mcp-gateway-sign-in FR-060). */
export function instructionsFor(mode: "full" | "agent" | "people"): string {
  if (mode === "people") {
    return PEOPLE_INSTRUCTIONS;
  }

  return mode === "agent"
    ? SERVER_INSTRUCTIONS
    : `${SERVER_INSTRUCTIONS}\n\n${SIGN_IN_INSTRUCTION}`;
}

// Conventions that hold for every lore_ tool, stated once here instead of in each tool description to keep the always-loaded tool schema small. The session rules ride here too: the MCP client delivers instructions every session, where the systemPromptSuffix install.sh once wrote was never read.
const SERVER_INSTRUCTIONS = `Lore serves shared org context (conventions, ADRs, memories, facts, knowledge graph) plus a task pipeline to Claude Code. Tool names share the lore_ prefix as a namespace.

These hold for every lore_ tool, so individual descriptions omit them:
- Errors come back as text, never thrown.
- Every data operation is an HTTP call to LORE_API_URL (requires LORE_INGEST_TOKEN); this adapter holds no database. A few memory tools fall back to ~/.lore files when no API is configured.
- Read tools are cached; write tools invalidate the caches they touch.

Session rules:
1. First action: call lore_assemble_context with a query describing the task (one ordered bundle of conventions, ADRs, memories, facts and graph).
2. Before planning or building: call lore_search_memory, with several queries (exact terms, likely key names, broader descriptions); one empty search does not mean nothing exists.
3. During work: lore_search_context for patterns and history, lore_query_graph for entity relationships, lore_get_run and lore_get_run_node_logs for an assembly-line run's state and logs.
4. Before the session ends: lore_write_memory with key "session-summary/{repo}/{date}" for decisions, corrections and non-obvious learnings, and lore_write_episode with raw observations.

For full return shapes, path-specific argument behavior, and a "choosing between similar tools" matrix, see docs/mcp-tools-reference.md.`;

// What a person's client is told: only tools the people gateway offers, and no rule to write a memory or an episode.
const PEOPLE_INSTRUCTIONS = `Lore serves a team's shared context and its plans to Claude, for the person signed in. Tool names share the lore_ prefix as a namespace.

- Errors come back as text, never thrown.
- Through this connection you read Lore and work on plans; nothing else is offered.

How to work:
1. Start with lore_assemble_context and a query describing the task, then lore_search_memory and lore_search_context for what the team already knows.
2. A plan: read it with lore_plan_read before any lore_plan_edit, and keep what a person wrote.
3. Following work: lore_list_runs and lore_get_run for a run's state, lore_search_tickets for its tickets, lore_get_pr_status and lore_get_ci_failures for its pull request.`;

const SIGN_IN_INSTRUCTION =
  "When a tool answers that the person is not signed in to Lore, call lore_sign_in and show them the code and link it returns; lore_sign_out ends the session.";
