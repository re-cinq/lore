import { defineStation } from "@re-cinq/floor-station";
import { LoreClient, LoreError } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

function nullWhenNotFound(error: unknown): null {
  if (error instanceof LoreError && error.code === "not_found") {
    return null;
  }
  throw error;
}

defineStation("summarise-issue", async ({ needs }) => {
  const { issues } = lore.project(needs.repo);
  const number = Number(needs.issue_number);
  const issue = await issues.get(number).catch(nullWhenNotFound);

  if (issue === null) {
    return {
      outcome: "failed",
      error: `no issue #${needs.issue_number} in ${needs.repo}`,
    };
  }
  const summary = await issues.create({
    title: `Summary of #${issue.number}: ${issue.title}`,
    body: (issue.body ?? "").split(". ")[0],
    labels: ["summary"],
  });

  return {
    outcome: "success",
    produced: { summary_issue: String(summary.number) },
  };
});
