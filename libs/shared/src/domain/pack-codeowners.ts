// The CODEOWNERS entries that put a repository's `.lore/` pack folders under review (specs/repo-packs FR-RP-25).

import { ownersOfPath, parseCodeowners } from "./codeowners.js";

export const PACK_FOLDERS = [".lore/agents/", ".lore/skills/", ".lore/lines/"];

const HEADING =
  "# Lore reads these folders at the default branch: a change to them changes what this repository's agents run.";

/** The file with an entry for each pack folder no row owns yet, given to the owners of `CLAUDE.md`. Null when every folder has an owner, or when `CLAUDE.md` has none to name. */
export function withPackOwners(text: string): string | null {
  const rows = parseCodeowners(text);
  const owners = ownersOfPath("CLAUDE.md", rows);
  const unowned = PACK_FOLDERS.filter(
    (folder) => ownersOfPath(`${folder}file.md`, rows).length === 0,
  );

  if (owners.length === 0 || unowned.length === 0) {
    return null;
  }

  return [
    text.trimEnd(),
    "",
    HEADING,
    ...unowned.map((folder) => `${folder} ${owners.join(" ")}`),
    "",
  ].join("\n");
}
