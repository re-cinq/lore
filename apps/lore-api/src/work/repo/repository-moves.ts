/** Whether the operator has said the first Step 4 release is the one a rollback returns to (FR-242): only the exact value `true`. */
export function repositoryMovesOn(env: {
  LORE_REPOSITORY_MOVES?: string;
}): boolean {
  return env.LORE_REPOSITORY_MOVES === "true";
}
