import {
  identityWorkflow,
  ingestWorkflowContent,
  TRACE_IMPACT_WORKFLOW_CONTENT,
} from "@re-cinq/lore-shared";
import { describe, expect, it } from "vitest";
import {
  ingestChange,
  traceImpactChange,
  type WorkflowChange,
  type WorkflowContext,
} from "./workflow-plan.js";

const TWO_MODE = ingestWorkflowContent("main");
const IDENTITY = identityWorkflow(TWO_MODE);
const STALE_TWO_MODE = TWO_MODE.replace(
  "# lore-ingest-version: 12",
  "# lore-ingest-version: 11",
);
const STALE_IDENTITY = IDENTITY.replace(
  "# lore-ingest-version: 12",
  "# lore-ingest-version: 11",
);

const MOVING: WorkflowContext = { mode: "identity", movesOn: true };
const TOKEN: WorkflowContext = { mode: "token", movesOn: true };
const NO_MODE: WorkflowContext = { mode: null, movesOn: true };
const OFF_IDENTITY: WorkflowContext = { mode: "identity", movesOn: false };
const OFF_TOKEN: WorkflowContext = { mode: "token", movesOn: false };
const OFF_NO_MODE: WorkflowContext = { mode: null, movesOn: false };
const NOT_MOVING = { TOKEN, NO_MODE, OFF_IDENTITY, OFF_TOKEN, OFF_NO_MODE };

const FORMS = new Map([
  [IDENTITY, "identity"],
  [TWO_MODE, "two-mode"],
]);

function said(change: WorkflowChange | null) {
  if (change === null) {
    return null;
  }
  const text = change.content("main");

  return {
    added: change.added,
    updated: change.updated,
    moved: change.moved,
    form: FORMS.get(text) ?? "?",
  };
}

function eachNotMoving(text: string | null) {
  return Object.fromEntries(
    Object.entries(NOT_MOVING).map(([name, context]) => [
      name,
      said(ingestChange(text, context)),
    ]),
  );
}

function all<Value>(value: Value) {
  return Object.fromEntries(
    Object.keys(NOT_MOVING).map((name) => [name, value]),
  );
}

describe("ingestChange off the move (token mode, no recorded mode, moves off)", () => {
  it("replaces a stale lore-ingest.yml that reads the secret with the two-mode template, and moves nothing", () => {
    expect(eachNotMoving(STALE_TWO_MODE)).toEqual(
      all({ added: false, updated: true, moved: false, form: "two-mode" }),
    );
  });

  it("adds the two-mode template where lore-ingest.yml is missing", () => {
    expect(eachNotMoving(null)).toEqual(
      all({ added: true, updated: false, moved: false, form: "two-mode" }),
    );
  });

  it("leaves a current lore-ingest.yml alone though it reads the secret", () => {
    expect(eachNotMoving(TWO_MODE)).toEqual(all(null));
  });

  it("keeps a stale file that is already in the identity form in the identity form", () => {
    expect(eachNotMoving(STALE_IDENTITY)).toEqual(
      all({ added: false, updated: true, moved: false, form: "identity" }),
    );
  });

  it("leaves a current file in the identity form alone", () => {
    expect(eachNotMoving(IDENTITY)).toEqual(all(null));
  });
});

describe("ingestChange on an identity repository with the moves on", () => {
  it("moves a current file that still reads the secret onto the identity form", () => {
    expect(said(ingestChange(TWO_MODE, MOVING))).toEqual({
      added: false,
      updated: false,
      moved: true,
      form: "identity",
    });
  });

  it("updates and moves a stale file that reads the secret in one change", () => {
    expect(said(ingestChange(STALE_TWO_MODE, MOVING))).toEqual({
      added: false,
      updated: true,
      moved: true,
      form: "identity",
    });
  });

  it("adds the identity form where the file is missing", () => {
    expect(said(ingestChange(null, MOVING))).toEqual({
      added: true,
      updated: false,
      moved: false,
      form: "identity",
    });
  });

  it("updates a stale identity file without calling it moved, and leaves a current one alone", () => {
    expect({
      stale: said(ingestChange(STALE_IDENTITY, MOVING)),
      current: said(ingestChange(IDENTITY, MOVING)),
    }).toEqual({
      stale: { added: false, updated: true, moved: false, form: "identity" },
      current: null,
    });
  });
});

describe("ingestChange and the default branch", () => {
  it("renders the template with the branch it is given", () => {
    const stale = ingestChange(STALE_TWO_MODE, OFF_TOKEN);
    const moved = ingestChange(STALE_TWO_MODE, MOVING);

    expect({
      twoMode: stale?.content("develop") === ingestWorkflowContent("develop"),
      identity:
        moved?.content("develop") ===
        identityWorkflow(ingestWorkflowContent("develop")),
    }).toEqual({ twoMode: true, identity: true });
  });
});

describe("traceImpactChange", () => {
  const CURRENT = identityWorkflow(TRACE_IMPACT_WORKFLOW_CONTENT);
  const V2 = `# lore-trace-impact-version: 2\nenv:\n  LORE_INGEST_TOKEN: \${{ secrets.LORE_INGEST_TOKEN }}\n`;

  function saidOf(text: string | null) {
    const change = traceImpactChange(text);

    return change === null
      ? null
      : {
          added: change.added,
          updated: change.updated,
          moved: change.moved,
          current: change.content("main") === CURRENT,
        };
  }

  it("adds a missing workflow, updates and moves a version 2 one, updates a stale one that reads no secret, and leaves a current one alone", () => {
    expect({
      missing: saidOf(null),
      v2: saidOf(V2),
      stale: saidOf("name: a form of its own\n"),
      current: saidOf(CURRENT),
    }).toEqual({
      missing: { added: true, updated: false, moved: false, current: true },
      v2: { added: false, updated: true, moved: true, current: true },
      stale: { added: false, updated: true, moved: false, current: true },
      current: null,
    });
  });
});
