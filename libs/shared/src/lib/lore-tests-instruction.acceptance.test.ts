import { describe, expect, it } from "vitest";
import { LORE_TESTS_INSTRUCTION } from "./lore-tests-instruction.js";

const STATE_FETCH_PATTERN =
  /(?:fetch(?:es|ing)?\b[^.\n]*\b(?:ingest[- ]?state|state)\b|\bstate\s+fetch\b)/i;
const DIFF_LAST_INGESTED_PATTERN =
  /diff(?:s|ing)?\b[^.\n]*last[- ]ingested\s+commit/i;
const JSON_DELTA_POST_PATTERN =
  /(?:POST(?:s|ing)?\b[^.\n]*(?:JSON\s+delta|delta\s+as\s+JSON)|JSON\s+delta\s+POST)/i;
const CHUNKING_PATTERN = /\bchunk(?:ing|ed|s)?\b|chunk[- ]?webhook/i;

describe("LORE_TESTS_INSTRUCTION incremental handshake", () => {
  it("teaches the incremental ingest-state fetch, diff, and JSON delta POST handshake instead of chunked webhook posting", () => {
    expect({
      teachesStateFetch: STATE_FETCH_PATTERN.test(LORE_TESTS_INSTRUCTION),
      teachesDiffAgainstLastIngested: DIFF_LAST_INGESTED_PATTERN.test(
        LORE_TESTS_INSTRUCTION,
      ),
      requiresFullHistory: LORE_TESTS_INSTRUCTION.includes("fetch-depth: 0"),
      teachesJsonDeltaPost: JSON_DELTA_POST_PATTERN.test(
        LORE_TESTS_INSTRUCTION,
      ),
      bindsApiUrl: LORE_TESTS_INSTRUCTION.includes(
        "LORE_API_URL: ${{ secrets.LORE_INGEST_URL || vars.LORE_INGEST_URL || vars.LORE_API_URL }}",
      ),
      forbidsWebhookUrl: LORE_TESTS_INSTRUCTION.includes(
        "Do not pass `LORE_WEBHOOK_URL`",
      ),
      mentionsWebhookVar: LORE_TESTS_INSTRUCTION.includes(
        "vars.LORE_WEBHOOK_URL",
      ),
      describesChunking: CHUNKING_PATTERN.test(LORE_TESTS_INSTRUCTION),
    }).toEqual({
      teachesStateFetch: true,
      teachesDiffAgainstLastIngested: true,
      requiresFullHistory: true,
      teachesJsonDeltaPost: true,
      bindsApiUrl: true,
      forbidsWebhookUrl: true,
      mentionsWebhookVar: false,
      describesChunking: false,
    });
  });
});
