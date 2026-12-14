// The switch-over of one repository (specs/utopia-graph-mirror FR22.16, docs/building-lore/utopia-edge-switchover.md): moves its relations between statement items and edges, one group and one state at a time, towards a target. Each call goes as far as it can and says what it waits for; the next call takes it up from the stored states and the progress recorded with them, so it can stop anywhere.

import type { EdgeStates } from "@re-cinq/lore-shared/utopia/edge-phases.js";
import {
  abandonsEdges,
  moveWords,
  nextMove,
  owesPush,
  relationsOf,
  statesAfter,
  type Move,
} from "./switch-moves.js";
import {
  firstHeld,
  gateOf,
  landedAtTarget,
  needsSetsLanded,
  writtenUnbound,
} from "./switch-gates.js";
import type { SwitchProgress } from "../../../outbound/utopia/edge-switch-ledger.js";
import {
  BaseBusy,
  listed,
  type Held,
  type Refused,
  type SwitchOverDeps,
  type SwitchOverReport,
  type Turn,
} from "./switch-port.js";

/** What one call keeps over its turns. */
type Call = Pick<Turn, "steps" | "decided">;

/** More turns than any target needs: four groups, three states each, and a turn or two per check. */
const MAX_TURNS = 40;

export async function advanceSwitchOver(
  deps: SwitchOverDeps,
  target: EdgeStates,
): Promise<SwitchOverReport> {
  const call: Call = { steps: [], decided: new Set() };
  let held: Held | "done" = "again";

  for (let turn = 0; turn < MAX_TURNS && held === "again"; turn++) {
    held = await takeTurn(deps, target, call).catch(waitWhenBusy);
  }
  const { states } = await deps.read();

  return {
    states,
    target,
    done: held === "done",
    waiting: waitOf(held),
    steps: call.steps,
  };
}

/** What the call did before the read stays done and is reported. */
function waitWhenBusy(failure: unknown): Held {
  if (!(failure instanceof BaseBusy)) {
    throw failure;
  }

  return { waiting: failure.message };
}

function waitOf(held: Held | "done"): string | null {
  if (held === "done") {
    return null;
  }

  return typeof held === "object"
    ? held.waiting
    : "more steps than one call takes; call again";
}

/** One turn: the pushes the last change owes, then the next move's checks, then the move. A move back out of `writing` or `edges` does not wait for those pushes: a set Utopia refuses for good would otherwise keep the repository from ever going back. */
async function takeTurn(
  deps: SwitchOverDeps,
  target: EdgeStates,
  call: Call,
): Promise<Held | "done"> {
  const turn: Turn = { deps, ...(await deps.read()), ...call };

  if (setWithoutTheJob(turn)) {
    return takenUp(turn);
  }
  const move = nextMove(turn.states, target);
  const pushed = await pushesBefore(turn, move);

  if (pushed !== "go") {
    return pushed;
  }

  return move ? moved(turn, move) : landedAtTarget(turn);
}

function pushesBefore(turn: Turn, move: Move | null): Promise<Held> {
  return move && abandonsEdges(move) ? Promise.resolve("go") : owedPushes(turn);
}

/** States that are off `statements` with no change of the job on record: someone set them by hand, and nothing says which files were written since. */
function setWithoutTheJob({ states, progress }: Turn): boolean {
  return progress.changedAt === null && Object.keys(states).length > 0;
}

/** The states are written again as they stand, which stamps the progress: every document and test file is then written again before the next move, as after a change of the job's own. */
async function takenUp({ deps, states, progress, steps }: Turn): Promise<Held> {
  const refused = await deps.change({
    states,
    progress: {
      quietAt: null,
      owed: { coverage: true, docs: true },
      unbound: progress.unbound,
    },
    setsLanded: false,
  });

  if (refused) {
    return { waiting: REFUSED[refused] };
  }
  steps.push("took up states set without the job: every file is written again");

  return "again";
}

async function moved(turn: Turn, move: Move): Promise<Held> {
  const held = await beforeChange(turn, move);

  if (held !== "go") {
    return held;
  }
  const refused = await turn.deps.change({
    states: statesAfter(turn.states, move),
    progress: progressAfter(turn.progress, move),
    setsLanded: needsSetsLanded(move),
  });

  if (refused) {
    return { waiting: REFUSED[refused] };
  }
  turn.steps.push(moveWords(move));

  return "again";
}

/** A state changes only between test reports: a report that began under other states still writes files under them. The change itself looks again under the lock, as a report can begin while Utopia is asked. */
async function beforeChange(turn: Turn, move: Move): Promise<Held> {
  if (await turn.deps.reportRunning()) {
    return { waiting: REPORT_RUNNING };
  }

  return gateOf(move)(turn, move);
}

function progressAfter(
  progress: SwitchProgress,
  move: Move,
): Omit<SwitchProgress, "changedAt"> {
  const { coverage, docs } = move.group;
  const left = relationsOf(move) as readonly string[];
  const unbound = Object.entries(progress.unbound).filter(
    ([relation]) => !(move.to === "statements" && left.includes(relation)),
  );

  const owes = owesPush(move);

  return {
    quietAt: null,
    owed: {
      coverage: progress.owed.coverage || (owes && coverage),
      docs: progress.owed.docs || (owes && docs),
    },
    unbound: Object.fromEntries(unbound),
  };
}

/** The documents are pushed by the job itself; the test files are written by the next full test report, which only CI can send, as Lore keeps no covered lines. A relation written as edges whose phrase stands bound again is unbound first: Utopia refuses its sets, so the pushes below could not land. */
async function owedPushes(turn: Turn): Promise<Held> {
  const { coverage, docs } = turn.progress.owed;

  if (!coverage && !docs) {
    return "go";
  }

  return firstHeld([
    () => writtenUnbound(turn),
    () => owedDocs(turn),
    () => owedCoverage(turn),
  ]);
}

async function owedDocs({ deps, progress, steps }: Turn): Promise<Held> {
  if (!progress.owed.docs) {
    return "go";
  }
  const failed = await deps.pushDocs();

  if (failed.length > 0) {
    return { waiting: `documents not pushed again: ${listed(failed)}` };
  }
  await deps.saveProgress({
    ...progress,
    owed: { ...progress.owed, docs: false },
  });
  steps.push("pushed the documents again");

  return "again";
}

/** The files count from the time no report part was owed after the change: a part that began before the change builds its items under the states it began with, and it is owed until it is mirrored. */
async function owedCoverage(turn: Turn): Promise<Held> {
  const { deps, progress } = turn;

  if (!progress.owed.coverage) {
    return "go";
  }

  if (progress.quietAt === null) {
    return quieted(turn);
  }
  await deps.forgetGoneTestFiles();
  const behind = await deps.testFilesBehind(progress.quietAt);

  return behind.count === 0
    ? reported(turn)
    : {
        waiting: `${behind.count} test files not reported since ${progress.quietAt} (${listed(behind.sample)}); the next full test report of the default branch writes them`,
      };
}

/** Once every test file was reported the push is owed no more, so a later write that touches a file's row, such as the cleanup's set deletes, does not ask for another report. */
async function reported({ deps, progress }: Turn): Promise<Held> {
  await deps.saveProgress({
    ...progress,
    owed: { ...progress.owed, coverage: false },
  });

  return "again";
}

async function quieted({ deps }: Turn): Promise<Held> {
  if (await deps.reportRunning()) {
    return { waiting: REPORT_RUNNING };
  }
  await deps.markQuiet();

  return "again";
}

const REPORT_RUNNING =
  "a test report of the repository is still being mirrored; its states change between reports, and the files count from the report after it";

const REFUSED: Readonly<Record<Refused, string>> = {
  report: REPORT_RUNNING,
  sets: "a file write that ended as the states were to change left an edge set open; the next push of its file writes it again",
};
