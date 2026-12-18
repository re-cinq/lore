import { describe, it, expect } from "vitest";
import { LORE_TESTS_INSTRUCTION } from "./lore-tests-instruction.js";

describe("LORE_TESTS_INSTRUCTION", () => {
  it("is a non-empty string", () => {
    expect(typeof LORE_TESTS_INSTRUCTION).toBe("string");
    expect(LORE_TESTS_INSTRUCTION.length).toBeGreaterThan(0);
  });

  it("names no concrete language or test runner", () => {
    const languageOrRunner =
      /\b(python|pytest|ruby|rspec|golang|go test|cargo|rust|npm|yarn|pnpm|vitest|jest|mocha|junit|gradle|maven|phpunit|dotnet|java(script)?|typescript)\b/i;

    expect(LORE_TESTS_INSTRUCTION).not.toMatch(languageOrRunner);
  });

  it("keeps the ingest job on push to the default branch only, never on pull_request", () => {
    expect(LORE_TESTS_INSTRUCTION).toMatch(
      /ingest job runs only on `push` to the repository's default branch, never on `pull_request`/,
    );
  });

  it("adds a pull_request trigger with opened, synchronize and reopened, without ready_for_review", () => {
    expect(LORE_TESTS_INSTRUCTION).toContain("opened, synchronize, reopened");
    expect(LORE_TESTS_INSTRUCTION).not.toContain("ready_for_review");
  });

  it("describes a draft-only job gated on github.event.pull_request.draft == true", () => {
    expect(LORE_TESTS_INSTRUCTION).toContain(
      "github.event.pull_request.draft == true",
    );
  });

  it("runs lore-code-trace --affected against the base branch without --post and without soft-fail", () => {
    expect(LORE_TESTS_INSTRUCTION).toContain(
      "./lore-code-trace --affected --base origin/${{ github.base_ref }}",
    );
    expect(LORE_TESTS_INSTRUCTION).toMatch(
      /draft job[^]*without `--post`[^]*fails the job when a selected test fails/i,
    );
  });

  it("tells the agent to add run_all_when, test_dirs and list_files to .lore/test-commands.yml when absent", () => {
    expect(LORE_TESTS_INSTRUCTION).toContain("run_all_when");
    expect(LORE_TESTS_INSTRUCTION).toContain("test_dirs");
    expect(LORE_TESTS_INSTRUCTION).toContain("list_files");
  });

  it("states the repo's own CI workflows are not changed", () => {
    expect(LORE_TESTS_INSTRUCTION).toMatch(
      /repo's own CI workflows (are|is) not changed/i,
    );
  });

  it("instructs downloading and running the lore-code-trace orchestrator binary", () => {
    expect(LORE_TESTS_INSTRUCTION).toContain("/dist/lore-code-trace/");
    expect(LORE_TESTS_INSTRUCTION).toContain("lore-code-trace --post");
  });

  it("instructs running the .lore/test-commands.yml commands", () => {
    expect(LORE_TESTS_INSTRUCTION).toContain(".lore/test-commands.yml");
  });

  it("instructs one subdir-scoped job per detected toolchain for monorepos", () => {
    expect(LORE_TESTS_INSTRUCTION).toMatch(/per detected test toolchain/i);
    expect(LORE_TESTS_INSTRUCTION).toContain("working-directory");
  });

  it("passes LORE_API_URL bound the way lore-ingest.yml binds its URL, never the unset LORE_WEBHOOK_URL (#1203)", () => {
    expect({
      bindsApiUrl: LORE_TESTS_INSTRUCTION.includes(
        "LORE_API_URL: ${{ secrets.LORE_INGEST_URL || vars.LORE_INGEST_URL || vars.LORE_API_URL }}",
      ),
      forbidsWebhookUrl: LORE_TESTS_INSTRUCTION.includes(
        "Do not pass `LORE_WEBHOOK_URL`",
      ),
      mentionsWebhookVar: LORE_TESTS_INSTRUCTION.includes(
        "vars.LORE_WEBHOOK_URL",
      ),
    }).toEqual({
      bindsApiUrl: true,
      forbidsWebhookUrl: true,
      mentionsWebhookVar: false,
    });
  });

  it("checks out full history so the orchestrator can diff against the last ingested commit", () => {
    expect(LORE_TESTS_INSTRUCTION).toContain("fetch-depth: 0");
  });

  it("has the draft job warn and skip when the Lore URL is unset or the download fails, failing only on a failed test", () => {
    expect(LORE_TESTS_INSTRUCTION).toMatch(
      /draft job[^]*When `LORE_INGEST_URL` is empty or the download still fails, it warns and skips its remaining steps instead of failing: only a failed selected test fails a draft/,
    );
  });

  it("gives each download 7 attempts 30 seconds apart, and skips the run when one still fails", () => {
    expect({
      retriesDownload: LORE_TESTS_INSTRUCTION.includes(
        "curl --connect-timeout 20 --retry 6 --retry-delay 30 --retry-all-errors",
      ),
      skipsOnFailure: LORE_TESTS_INSTRUCTION.includes(
        "a download that still fails warns and skips the run",
      ),
    }).toEqual({ retriesDownload: true, skipsOnFailure: true });
  });

  it("tells authors to grant id-token write and contents read, and never to read the ingest secret", () => {
    expect({
      grantsIdToken: LORE_TESTS_INSTRUCTION.includes("`id-token: write`"),
      grantsContentsRead: LORE_TESTS_INSTRUCTION.includes("`contents: read`"),
      passesSecret: LORE_TESTS_INSTRUCTION.includes(
        "secrets.LORE_INGEST_TOKEN",
      ),
      forbidsReadingToken: LORE_TESTS_INSTRUCTION.includes(
        "Do not read `LORE_INGEST_TOKEN`",
      ),
    }).toEqual({
      grantsIdToken: true,
      grantsContentsRead: true,
      passesSecret: false,
      forbidsReadingToken: true,
    });
  });

  it("gates the ingest job with if: github.event_name != 'pull_request'", () => {
    expect(LORE_TESTS_INSTRUCTION).toContain(
      "github.event_name != 'pull_request'",
    );
  });

  it("tells the run step to fetch ingest-state, diff, and POST a JSON delta, with no chunking", () => {
    expect(LORE_TESTS_INSTRUCTION).toMatch(
      /`\.\/lore-code-trace --post` fetches ingest-state, diffs against the last-ingested commit, and POSTs a JSON delta/,
    );
    expect(LORE_TESTS_INSTRUCTION).not.toMatch(/\bchunk/i);
  });

  it("gives each ingest job its own concurrency group that cancels no running upload", () => {
    expect(LORE_TESTS_INSTRUCTION).toMatch(
      /each ingest job a `concurrency` group of its own[^\n]*`cancel-in-progress: false`/,
    );
  });
});
