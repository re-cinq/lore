import { describe, expect, it } from "vitest";
import { MANUAL_EDIT, moveTestsWorkflow } from "./tests-workflow.js";

const WRITTEN_BY_1_3_0_FOR_GO = `name: Lore Tests

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read

jobs:
  go-tests:
    name: Go tests (Lore report)
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          fetch-depth: 0

      - name: Fetch lore-code-trace
        id: fetch
        env:
          LORE_INGEST_URL: \${{ secrets.LORE_INGEST_URL || vars.LORE_INGEST_URL || vars.LORE_API_URL }}
        run: |
          curl -fsSL -o lore-code-trace "\${LORE_INGEST_URL}/dist/lore-code-trace/linux-amd64"
          chmod +x lore-code-trace

      - name: Run tests and ingest to Lore
        if: steps.fetch.outputs.ok == 'true'
        env:
          LORE_API_URL: \${{ secrets.LORE_INGEST_URL || vars.LORE_INGEST_URL || vars.LORE_API_URL }}
          LORE_INGEST_TOKEN: \${{ secrets.LORE_INGEST_TOKEN }}
        run: ./lore-code-trace --post || echo "::warning::Lore test ingest failed"
`;

const SECRET_LINE =
  "          LORE_INGEST_TOKEN: ${{ secrets.LORE_INGEST_TOKEN }}";

function rewritten(text: string): string {
  const move = moveTestsWorkflow(text);

  return move.kind === "rewrite" ? move.content : `not rewritten: ${move.kind}`;
}

function reasonOf(text: string): string {
  const move = moveTestsWorkflow(text);

  return move.kind === "manual" ? move.reason : `no reason: ${move.kind}`;
}

describe("moveTestsWorkflow", () => {
  it("swaps the secret for LORE_CI_AUTH identity and grants id-token write, leaving every other line as it was", () => {
    expect(rewritten(WRITTEN_BY_1_3_0_FOR_GO)).toBe(
      WRITTEN_BY_1_3_0_FOR_GO.replace(
        SECRET_LINE,
        "          LORE_CI_AUTH: identity",
      ).replace(
        "permissions:\n  contents: read\n",
        "permissions:\n  contents: read\n  id-token: write\n",
      ),
    );
  });

  it("keeps the soft-fail tail of the report step, so a Lore outage still does not fail the repository's CI", () => {
    expect(rewritten(WRITTEN_BY_1_3_0_FOR_GO)).toContain(
      'run: ./lore-code-trace --post || echo "::warning::Lore test ingest failed"',
    );
  });

  it("answers moved for a file that reads no LORE_INGEST_TOKEN secret", () => {
    const moved = rewritten(WRITTEN_BY_1_3_0_FOR_GO);

    expect([
      moveTestsWorkflow(moved).kind,
      moveTestsWorkflow("name: Lore Tests\njobs: {}\n").kind,
    ]).toEqual(["moved", "moved"]);
  });

  it("grants id-token write in the job's own permissions when the job has them", () => {
    const text = WRITTEN_BY_1_3_0_FOR_GO.replace(
      "    runs-on: ubuntu-latest\n",
      "    runs-on: ubuntu-latest\n    permissions:\n      contents: read\n",
    );

    expect(rewritten(text)).toContain(
      "    permissions:\n      contents: read\n      id-token: write\n    steps:",
    );
    expect(rewritten(text)).toContain(
      "permissions:\n  contents: read\n\njobs:",
    );
  });

  it("gives the job a permissions block that keeps contents read when the file has none", () => {
    const text = WRITTEN_BY_1_3_0_FOR_GO.replace(
      "permissions:\n  contents: read\n\n",
      "",
    );

    expect(rewritten(text)).toContain(
      "  go-tests:\n    permissions:\n      contents: read\n      id-token: write\n    name: Go tests (Lore report)\n",
    );
  });

  it("raises an id-token permission that is set to something else", () => {
    const text = WRITTEN_BY_1_3_0_FOR_GO.replace(
      "  contents: read\n\njobs:",
      "  contents: read\n  id-token: none\n\njobs:",
    );

    expect(rewritten(text)).toContain(
      "permissions:\n  contents: read\n  id-token: write\n\njobs:",
    );
  });

  it("drops the secret line where the step already passes LORE_CI_AUTH, and adds no second one", () => {
    const text = WRITTEN_BY_1_3_0_FOR_GO.replace(
      SECRET_LINE,
      `          LORE_CI_AUTH: \${{ vars.LORE_CI_AUTH }}\n${SECRET_LINE}`,
    );
    const out = rewritten(text);

    expect({
      authLines: out
        .split("\n")
        .filter((line) => line.includes("LORE_CI_AUTH")),
      readsSecret: out.includes("LORE_INGEST_TOKEN"),
    }).toEqual({
      authLines: ["          LORE_CI_AUTH: ${{ vars.LORE_CI_AUTH }}"],
      readsSecret: false,
    });
  });

  it("moves every job of a workflow with one job per toolchain", () => {
    const second = WRITTEN_BY_1_3_0_FOR_GO.slice(
      WRITTEN_BY_1_3_0_FOR_GO.indexOf("  go-tests:"),
    ).replace("  go-tests:", "  node-tests:");
    const out = rewritten(WRITTEN_BY_1_3_0_FOR_GO + second);

    expect({
      authLines: out.split("\n").filter((line) => /LORE_CI_AUTH/.test(line))
        .length,
      grants: out.split("\n").filter((line) => /id-token: write/.test(line))
        .length,
      readsSecret: out.includes("LORE_INGEST_TOKEN"),
    }).toEqual({ authLines: 2, grants: 1, readsSecret: false });
  });

  it("finds the job under a jobs line that carries a comment", () => {
    expect(
      rewritten(WRITTEN_BY_1_3_0_FOR_GO.replace("jobs:\n", "jobs: # one\n")),
    ).toContain("          LORE_CI_AUTH: identity");
  });

  it("keeps Windows line endings", () => {
    const out = rewritten(WRITTEN_BY_1_3_0_FOR_GO.replaceAll("\n", "\r\n"));

    expect({
      everyLineEndsCrLf: !/[^\r]\n/.test(out),
      grant: out.includes("  contents: read\r\n  id-token: write\r\n"),
    }).toEqual({ everyLineEndsCrLf: true, grant: true });
  });
});

describe("moveTestsWorkflow refusals", () => {
  it("does not guess when the secret is read by a step that does not run lore-code-trace", () => {
    const text = WRITTEN_BY_1_3_0_FOR_GO.replace(
      'run: ./lore-code-trace --post || echo "::warning::Lore test ingest failed"',
      "run: ./report.sh",
    );

    expect(reasonOf(text)).toMatch(/does not run lore-code-trace/);
  });

  it("does not guess when the secret is also used outside the step's env", () => {
    const text = WRITTEN_BY_1_3_0_FOR_GO.replace(
      "run: ./lore-code-trace --post ||",
      'run: curl -H "Authorization: Bearer ${{ secrets.LORE_INGEST_TOKEN }}" "$LORE_API_URL/api/ingest" && ./lore-code-trace --post ||',
    );

    expect(reasonOf(text)).toMatch(
      /LORE_INGEST_TOKEN is still read on line 33/,
    );
  });

  it("does not guess when the step's script reads the variable itself", () => {
    const text = WRITTEN_BY_1_3_0_FOR_GO.replace(
      "run: ./lore-code-trace --post ||",
      'run: test -n "${LORE_INGEST_TOKEN}" && ./lore-code-trace --post ||',
    );

    expect(reasonOf(text)).toMatch(
      /LORE_INGEST_TOKEN is still read on line 33/,
    );
  });

  it("does not guess when permissions are written on one line", () => {
    const text = WRITTEN_BY_1_3_0_FOR_GO.replace(
      "permissions:\n  contents: read\n",
      "permissions: read-all\n",
    );

    expect(reasonOf(text)).toMatch(/permissions are written on one line/);
  });

  it("says what a person has to change", () => {
    expect(MANUAL_EDIT).toMatch(
      /replace the LORE_INGEST_TOKEN secret with `LORE_CI_AUTH: identity`.*`id-token: write`/,
    );
  });
});
