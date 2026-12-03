// A repository's loops: their switches, pauses and resume, over settings, runs and issues.
import { BACKLOG_LABEL_SEED } from "../../../domain/backlog/labels.js";
import type { ReportedVisit } from "../../../domain/loops/credit-failure.js";
import type { LoopKey, LoopSwitch } from "../../../domain/loops/loop-kinds.js";
import { loopPause, type LoopPause } from "../../../domain/loops/loop-pause.js";
import { repoLoops, type RepoLoop } from "../../../domain/loops/repo-loops.js";
import { resumeLoop } from "../../../domain/loops/resume-loop.js";
import type {
  SectionLimits,
  SectionReadWindow,
} from "../../../domain/loops/loop-sections.js";
import { readAutoMerge, type MergeReads } from "./auto-merge-read.js";
import {
  readCodeReview,
  type CodeReview,
  type ReviewReads,
} from "../../../domain/loops/sections/code-review-sections.js";
import type { AutoMerge } from "../../../domain/loops/sections/auto-merge-sections.js";
import {
  readIssueTriage,
  type IssueTriage,
  type TriageReads,
} from "../../../domain/loops/sections/issue-triage-sections.js";
import {
  digestQueues,
  type DailyDigest,
  type DigestReads,
} from "../../../domain/loops/sections/daily-digest-sections.js";
import {
  readSpecTickets,
  type SpecTickets,
  type TicketsReads,
} from "../../../domain/loops/sections/spec-tickets-sections.js";
import {
  readSpecUpkeep,
  type SpecUpkeep,
  type UpkeepReads,
} from "../../../domain/loops/sections/spec-upkeep-sections.js";
import {
  readImplementationLoop,
  type ImplementationLoop,
  type ImplementationLoopReads,
} from "../../../domain/loops/sections/implementation-loop-sections.js";
import { enforceTrue } from "../../../lib/enforce.js";
import type { IssueCollection } from "../issues/issues.js";
import type { FloorRuns } from "../runs/runs.js";
import type { SettingsPort } from "../settings/settings-port.js";

const RESUME_ACTOR = "lore:loop-resume";

export interface LoopsDeps {
  settings: SettingsPort;
  runs: Pick<FloorRuns, "retryStation"> & {
    visits(runId: string): Promise<ReportedVisit[]>;
  };
  issues: Pick<IssueCollection, "createLabels">;
}

/** What each loop's sections are read from, bound to the repository by the caller. */
export interface LoopSectionReads {
  implementation: ImplementationLoopReads;
  review: ReviewReads;
  merge: MergeReads;
  triage: TriageReads;
  upkeep: UpkeepReads;
  digest: DigestReads;
  tickets: TicketsReads;
}

/** The sections each loop answers. */
export interface LoopSectionAnswers {
  implementation: ImplementationLoop;
  review: CodeReview;
  merge: AutoMerge;
  triage: IssueTriage;
  upkeep: SpecUpkeep;
  digest: DailyDigest;
  tickets: SpecTickets;
}

export type SectionLoop = keyof LoopSectionReads;

/** Where a loop's sections are measured from: the time its windows count back from, and the page's row counts, which bound how far Recently addressed is gathered. */
export interface SectionWindow {
  now?: Date;
  limits?: SectionLimits;
}

const SECTION_READERS: {
  [Key in SectionLoop]: (
    reads: LoopSectionReads[Key],
    window: SectionReadWindow,
  ) => Promise<LoopSectionAnswers[Key]>;
} = {
  implementation: (reads, { limits }) => readImplementationLoop(reads, limits),
  review: (reads, { limits }) => readCodeReview(reads, limits),
  merge: readAutoMerge,
  triage: readIssueTriage,
  upkeep: readSpecUpkeep,
  digest: async (reads) => digestQueues(await reads.posts()),
  tickets: (reads, { now }) => readSpecTickets(reads, now),
};

export class Loops {
  constructor(
    private readonly fullName: string,
    private readonly deps: LoopsDeps,
  ) {}

  async list(): Promise<RepoLoop[]> {
    const { settings } = this.deps;
    const [record, onboarded] = await Promise.all([
      settings.record(this.fullName),
      settings.isOnboarded(this.fullName),
    ]);

    enforceTrue(
      record,
      Error,
      `${this.fullName} is not a repository Lore knows`,
    );

    return repoLoops(record.settings, {
      onboarded,
      onboardingPrUrl: record.onboardingPrUrl,
    });
  }

  /** Switching a loop on also forgets its pause; switching the implementation loop on also seeds its labels, and a code-host failure there is swallowed because the switch has already committed. */
  async switch({ key, enabled }: LoopSwitch): Promise<void> {
    await this.deps.settings.switchLoop(this.fullName, { key, enabled });

    if (enabled) {
      await this.resume(key);
    }

    if (key === "implementation" && enabled) {
      await this.seedBacklogLabels();
    }
  }

  /** One loop's shared sections, whole but for Recently addressed, which code review and auto merge gather only as far as the page's count reaches: the caller cuts them to the page's counts. `limits.recent` is how far the implementation loop gathers its Recently addressed too. `now` is where spec tickets measures its seven days back from and auto merge a pull request's age; the other loops' windows belong to their reads. */
  sections<Key extends SectionLoop>(
    key: Key,
    reads: LoopSectionReads[Key],
    { now = new Date(), limits = {} }: SectionWindow = {},
  ): Promise<LoopSectionAnswers[Key]> {
    return SECTION_READERS[key](reads, {
      fullName: this.fullName,
      now,
      limits,
    });
  }

  pause(key: LoopKey, pause: LoopPause): Promise<void> {
    return this.deps.settings.pauseLoop(this.fullName, key, pause);
  }

  /** Runs the station a pause starved again where the loop needs it, forgets the pause, and answers the run started again, or null. */
  async resume(key: LoopKey): Promise<string | null> {
    const { settings, runs } = this.deps;
    const pause = loopPause(key, await settings.rawSettings(this.fullName));

    return resumeLoop(key, pause, {
      resume: () => settings.resumeLoop(this.fullName, key),
      visits: (runId) => runs.visits(runId),
      rerun: async (runId, nodeId) => {
        await runs.retryStation({ runId, nodeId, actor: RESUME_ACTOR });
      },
    });
  }

  private async seedBacklogLabels(): Promise<void> {
    try {
      await this.deps.issues.createLabels(BACKLOG_LABEL_SEED);
    } catch (err) {
      console.warn(
        `[implementation-loop] label seeding for ${this.fullName} failed: ${String(err)}`,
      );
    }
  }
}
