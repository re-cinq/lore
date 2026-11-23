// Which headings hold acceptance criteria rather than statements: the graph projection and the Utopia read split a document's segments by the same rule.

/** True for any heading-variant title used across specs for acceptance/success/independent-test criteria — those segments project as AcceptanceCriterion, not Statement. */
export function isAcceptanceCriteriaHeading(heading: string | null): boolean {
  if (!heading) {
    return false;
  }
  const norm = heading
    .toLowerCase()
    .replace(/\*/g, "")
    .replace(/[:\s]+$/g, "")
    .trim();

  return (
    /acceptance criteria/.test(norm) ||
    norm === "success criteria" ||
    norm === "independent test criteria"
  );
}
