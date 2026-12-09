/** What the layers below a repository's pack are: Lore's build and the organisation pack's head commit. A repository's sync applies again when either changes. */
export function belowVersionOf(
  build: string | undefined,
  packCommit: string | null,
): string {
  return `${build || "dev"}:${packCommit ?? "none"}`;
}
