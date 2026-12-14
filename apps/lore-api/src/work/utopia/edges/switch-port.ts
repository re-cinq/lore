// What the switch-over of a repository runs on (switch-over.ts): the stored states and progress, the pushes of the repository, its push ledger and its knowledge base in Utopia.

import type { EdgeStates } from "@re-cinq/lore-shared/utopia/edge-phases.js";
import type {
  SwitchProgress,
  UnboundPhrase,
} from "../../../outbound/utopia/edge-switch-ledger.js";
import type { EdgeRelation } from "./switch-moves.js";

/** What a facts count of a relation is narrowed to: the facts statements are projected into, or the facts an edge set holds. */
export type FactOrigin = "statement" | "edge_set";

/** The repository's knowledge base in Utopia, as the job asks and changes it (re-cinq/utopia RC-072). */
export interface BaseMoves {
  /** The three reads throw `BaseBusy` when Utopia does not answer in time. The base's jobs queued, scheduled or running. */
  pending(): Promise<number>;
  facts(relation: EdgeRelation, origin: FactOrigin): Promise<number>;
  /** The phrase signatures bound to the relation now. */
  bound(relation: EdgeRelation): Promise<UnboundPhrase[]>;
  unbind(phrase: UnboundPhrase): Promise<void>;
  /** `held` when Utopia refuses the binding because an edge set of the base still holds the relation; `taken` when the signature stands bound to another relation meanwhile, which is left as it is. */
  bind(relation: EdgeRelation, phrase: UnboundPhrase): Promise<Bound>;
}

export type Bound = "bound" | "held" | "taken";

/** Utopia did not answer a read of the base in time (re-cinq/utopia RC-072: `504 timed_out` past the read timeout, as on a large relation with a cold cache): nothing failed, the call says so and the next one asks again. */
export class BaseBusy extends Error {
  constructor(read: string) {
    super(`Utopia did not answer ${read} in time; call again`);
    this.name = "BaseBusy";
  }
}

export interface SwitchOverDeps {
  read(): Promise<{ states: EdgeStates; progress: SwitchProgress }>;
  /** Writes the states under the exclusive edge-state lock and the progress with them, stamped with the time of the change, and lists the test files the ledger holds then. Under the lock, once every file write that was running has ended, it looks again: it changes nothing and answers why when a test report is owed to the mirror, or when the move needs every set landed and one is open. */
  change(change: StateChange): Promise<Refused | null>;
  saveProgress(progress: SwitchProgress): Promise<void>;
  /** Whether a part of a test report of the repository is still owed to the mirror. */
  reportRunning(): Promise<boolean>;
  /** Stamps the progress with the time no report part was owed. */
  markQuiet(): Promise<void>;
  /** Pushes every document again that was not written under the states in force; answers the documents that failed. */
  pushDocs(): Promise<string[]>;
  /** Takes off the switch-over's list the test files the ledger holds nothing for and the default branch no longer has. */
  forgetGoneTestFiles(): Promise<void>;
  /** The test files the ledger holds or the switch-over lists whose last write is not after `since`, or has not landed. */
  testFilesBehind(since: string): Promise<{ count: number; sample: string[] }>;
  /** The edge sets whose write or delete has not landed. */
  openSets(): Promise<number>;
  /** Deletes every set the repository's ledger holds, landed or open; answers how many files and documents held one, and the sets that failed. */
  cleanUpSets(): Promise<{ owners: number; failed: string[] }>;
  base: BaseMoves;
}

export interface StateChange {
  states: EdgeStates;
  progress: Omit<SwitchProgress, "changedAt">;
  /** The checks of the move counted the open sets: none may be open when the states are written. */
  setsLanded: boolean;
}

/** Why a change was not written: a test report is owed to the mirror, or an edge set is open. */
export type Refused = "report" | "sets";

export interface SwitchOverReport {
  states: EdgeStates;
  target: EdgeStates;
  done: boolean;
  /** What the job waits for, in words; null when it is done. */
  waiting: string | null;
  /** What this call did, in order. */
  steps: string[];
}

/** What one check answers: go on, look again from the stored state, or wait for what it names. */
export type Held = "go" | "again" | { waiting: string };

export interface Turn {
  deps: SwitchOverDeps;
  states: EdgeStates;
  progress: SwitchProgress;
  steps: string[];
  /** The phrase decisions this call already sent, by what they decide: each is sent once a call, so an answer that does not show yet is waited for, not sent again. */
  decided: Set<string>;
}

const LISTED = 3;

/** The first few of a list, and how many more there are. */
export function listed(names: readonly string[]): string {
  const more = names.length - LISTED;

  return `${names.slice(0, LISTED).join("; ")}${more > 0 ? `; and ${more} more` : ""}`;
}
