// The moved form of an installed workflow (specs/machine-callers-own-credentials FR-245, FR-246, FR-281, FR-282, FR-289): one function for the sweep, onboarding and the parity tests.
const TOKEN_ENV =
  /^ *LORE_INGEST_TOKEN: \$\{\{ secrets\.LORE_INGEST_TOKEN \}\}\n/gm;
// The unset-token refusal of the ingest step: an `elif` arm of the identity branch.
const TOKEN_ELIF =
  / *# Same class of misconfiguration: an unset token means every POST is\n[^\n]*\n *elif \[ -z "\$\{LORE_INGEST_TOKEN\}" \]; then\n[^\n]*\n[^\n]*\n/;
// The graph job's refusal, a block that only applies off identity.
const TOKEN_GUARD =
  / *# Same class of misconfiguration: an unset token means every POST is\n[^\n]*\n[^\n]*\n *if \[ "\$\{LORE_CI_AUTH\}" != "identity" \][^\n]*\n[^\n]*\n[^\n]*\n *fi\n/;

/** The canonical workflow with the shared-token path cut out: the run always trades GitHub's identity token, and no line names `LORE_INGEST_TOKEN`. */
export function identityWorkflow(canonical: string): string {
  return canonical
    .replace(TOKEN_ENV, "")
    .replace(TOKEN_GUARD, "")
    .replace(TOKEN_ELIF, "")
    .replace(
      /LORE_CI_AUTH: \$\{\{ vars\.LORE_CI_AUTH \}\}/g,
      "LORE_CI_AUTH: identity",
    )
    .replace(/LORE_INGEST_TOKEN/g, "LORE_IDENTITY_TOKEN");
}

/** The installed workflow as it must read: the two-mode template, or its moved form (FR-450). */
export function acceptedWorkflowForms(canonical: string): string[] {
  return [canonical, identityWorkflow(canonical)];
}

/** The installed text when it is one of the accepted forms, otherwise the two-mode template, so a comparison names the difference. */
export function installedAsAccepted(
  installed: string,
  canonical: string,
): string {
  return acceptedWorkflowForms(canonical).includes(installed)
    ? installed
    : canonical;
}
