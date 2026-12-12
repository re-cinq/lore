import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { LORE_TESTS_INSTRUCTION } from "../lib/lore-tests-instruction.js";
import {
  onboardTicketBody,
  onboardUpdateTicketBody,
} from "./onboard-content.js";

interface WorkflowStepEntry {
  name?: string;
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  run?: string;
}

describe("onboarding scaffolds the incremental test-report flow", () => {
  it("scaffolds .github/workflows/lore-tests.yml in the onboarding and update tickets with the incremental handshake instruction instead of chunk-webhook fan-out", () => {
    const firstTicket = onboardTicketBody("re-cinq/app");
    const updateTicket = onboardUpdateTicketBody("re-cinq/app");
    const owedWorkflowLine =
      "- `.github/workflows/lore-tests.yml` — only when absent. " +
      LORE_TESTS_INSTRUCTION;

    expect({
      firstOnboardScaffoldsWithInstruction:
        firstTicket.includes(owedWorkflowLine),
      updateOnboardScaffoldsWithInstruction:
        updateTicket.includes(owedWorkflowLine),
      updateRealignsWorkflow: updateTicket.includes(
        "Realign these workflows with their instruction above when they exist but no longer follow it, changing only what the instruction requires:\n- `.github/workflows/lore-tests.yml`",
      ),
      teachesHandshakeInTicket: firstTicket.includes(
        "`./lore-code-trace --post` fetches ingest-state, diffs against the last-ingested commit, and POSTs a JSON delta",
      ),
      requiresFullHistoryInTicket: firstTicket.includes("fetch-depth: 0"),
      forbidsWebhookUrlInTicket: firstTicket.includes(
        "Do not pass `LORE_WEBHOOK_URL`",
      ),
      mentionsChunkWebhookInTicket:
        /\bchunk(?:ing|ed|s)?\b|vars\.LORE_WEBHOOK_URL|ci-tests/i.test(
          firstTicket,
        ),
    }).toEqual({
      firstOnboardScaffoldsWithInstruction: true,
      updateOnboardScaffoldsWithInstruction: true,
      updateRealignsWorkflow: true,
      teachesHandshakeInTicket: true,
      requiresFullHistoryInTicket: true,
      forbidsWebhookUrlInTicket: true,
      mentionsChunkWebhookInTicket: false,
    });
  });

  it("runs lore-code-trace --post with fetch-depth 0 and LORE_API_URL in this repository's lore-tests.yml, with no LORE_WEBHOOK_URL or chunk-webhook fan-out", () => {
    const installed = readFileSync(
      new URL("../../../../.github/workflows/lore-tests.yml", import.meta.url),
      "utf8",
    );
    const parsed: { jobs: Record<string, { steps: WorkflowStepEntry[] }> } =
      parse(installed);
    const steps = parsed.jobs["test-report"].steps;

    expect({
      checkoutWith: steps
        .filter((step) => step.uses === "actions/checkout@v5")
        .map((step) => step.with),
      ingestStep: steps
        .filter((step) => step.name === "Run tests + ingest")
        .map((step) => ({
          apiUrl: step.env?.LORE_API_URL,
          postsDelta: step.run?.includes("./lore-code-trace --post"),
        })),
      mentionsChunkOrWebhook: /LORE_WEBHOOK_URL|ci-tests|\bchunk/i.test(
        installed,
      ),
    }).toEqual({
      checkoutWith: [{ "persist-credentials": false, "fetch-depth": 0 }],
      ingestStep: [
        {
          apiUrl:
            "${{ secrets.LORE_INGEST_URL || vars.LORE_INGEST_URL || vars.LORE_API_URL }}",
          postsDelta: true,
        },
      ],
      mentionsChunkOrWebhook: false,
    });
  });
});
