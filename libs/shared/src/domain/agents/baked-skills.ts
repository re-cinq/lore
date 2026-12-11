/** The skills built into the gateway image (`apps/mcp-server/agent-skills/skills/<name>`): the registry serves them before any catalogue row, so no repository file can replace one. */
export const BAKED_SKILL_NAMES: ReadonlySet<string> = new Set([
  "legacy-characterize",
  "lore-context",
  "tdd-loop",
]);
