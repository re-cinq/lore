import { describe, it, expect } from "vitest";
import {
  validateAfterIngest,
  type ValidatePoster,
} from "./validate-after-ingest.js";

const INGEST = { started: ["lore-ingest.yml"], gaps: [] };

function poster(
  status: number,
  body: string,
): ValidatePoster & { posted: [string, unknown][] } {
  const posted: [string, unknown][] = [];

  return {
    posted,
    post: (repo, ingest) => {
      posted.push([repo, ingest]);

      return Promise.resolve({ status, body });
    },
  };
}

describe("validateAfterIngest", () => {
  it("posts acme/app's first ingest and logs each check lore-api answered", async () => {
    const lines: string[] = [];
    const answer = JSON.stringify({
      at: "2026-11-28T10:00:00.000Z",
      webhook: {
        status: "passed",
        detail: "Lore's webhook is in place (hook 7)",
      },
      roundTrip: {
        status: "failed",
        detail:
          "GitHub cannot reach lore.example.com: unable to verify the first certificate",
      },
      ingestion: {
        status: "waiting",
        detail: "Waiting for lore-ingest.yml to store their first records",
      },
    });
    const lore = poster(200, answer);

    await validateAfterIngest(lore, "acme/app", INGEST, (line) =>
      lines.push(line),
    );

    expect({ posted: lore.posted, lines }).toEqual({
      posted: [["acme/app", INGEST]],
      lines: [
        "acme/app onboarding check: webhook passed: Lore's webhook is in place (hook 7)",
        "acme/app onboarding check: round trip failed: GitHub cannot reach lore.example.com: unable to verify the first certificate",
        "acme/app onboarding check: ingestion waiting: Waiting for lore-ingest.yml to store their first records",
      ],
    });
  });

  it("logs lore-api's 503 answer and does not throw", async () => {
    const lines: string[] = [];

    await validateAfterIngest(
      poster(503, `{"error":"no database"}`),
      "acme/app",
      INGEST,
      (line) => lines.push(line),
    );

    expect(lines).toEqual([
      `acme/app onboarding check not run: lore-api answered 503: {"error":"no database"}`,
    ]);
  });
});
