import { defineStation } from "@re-cinq/floor-station";
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

defineStation("summarise-issue", async ({ needs }) => {
  const { issues } = lore.project(needs.repo);
  const issue = await issues.get(Number(needs.issue_number)).catch(() => null);

  if (issue === null) {
    return {
      outcome: "failed",
      error: `could not read issue #${needs.issue_number}`,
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
