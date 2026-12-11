const INSTRUCTION_FILE = /^(?:(.+\/))?(?:CLAUDE|AGENTS)\.md$/;

/** What a convention file does for an agent working in the repository, read from its path. */
export function conventionFileRole(path: string): string {
  if (path.startsWith(".claude/rules/")) {
    return "Rule, added when a task matches it";
  }

  const instruction = INSTRUCTION_FILE.exec(path);

  if (!instruction) {
    return "Convention";
  }

  const folder = instruction[1];

  return folder
    ? `Instructions for work under ${folder}`
    : "Instructions every agent reads first";
}
