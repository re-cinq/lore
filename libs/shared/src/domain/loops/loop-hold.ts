// Why a loop starts nothing: the one guard holding it (off, paused, or, for the implementation loop only, not onboarded), with the sentence the Loops tab shows, read by the tick and the route alike.

import { loopSwitchedOn } from "./loop-enabled.js";
import type { LoopKey } from "./loop-kinds.js";
import { loopPause, pauseActive, type LoopPause } from "./loop-pause.js";

export type LoopHold = {
  guard: "loop_off" | "loop_paused" | "not_onboarded";
  sentence: string;
};

const onboardingHold: LoopHold = {
  guard: "not_onboarded",
  sentence:
    "On, but nothing starts: the repository's onboarding pull request has not merged",
};

const LOOPS_WAITING_FOR_ONBOARDING = new Set<LoopKey>(["implementation"]);

/** What the repository row says about its onboarding, as far as a loop's hold needs it. */
export interface RepoOnboarding {
  onboarded: boolean;
}

export function loopHold(
  key: LoopKey,
  settings: unknown,
  repo: RepoOnboarding,
): LoopHold | null {
  const waitsForOnboarding =
    LOOPS_WAITING_FOR_ONBOARDING.has(key) && !repo.onboarded;

  return (
    switchHold(key, settings) ?? (waitsForOnboarding ? onboardingHold : null)
  );
}

/** The hold the loop's own settings put on it, before onboarding is asked. */
export function switchHold(key: LoopKey, settings: unknown): LoopHold | null {
  if (!loopSwitchedOn(key, settings)) {
    return { guard: "loop_off", sentence: "Off: switch it on to start work" };
  }
  const pause = activePause(key, settings);

  return pause
    ? { guard: "loop_paused", sentence: `On, but paused: ${pause.reason}` }
    : null;
}

function activePause(key: LoopKey, settings: unknown): LoopPause | null {
  const pause = loopPause(key, settings);

  return pause !== null && pauseActive(pause, new Date()) ? pause : null;
}
