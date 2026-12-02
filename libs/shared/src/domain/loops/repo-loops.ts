// Each loop a repository can switch, as its Loops tab shows it: the switch, the pause while it holds, and the one guard that makes it start nothing.
import { LOOP_KINDS, type LoopKey, type LoopKind } from "./loop-kinds.js";
import { loopHold, type LoopHold } from "./loop-hold.js";
import { loopSwitchedOn } from "./loop-enabled.js";
import { loopPause, pauseActive, type LoopPause } from "./loop-pause.js";

export type RepoLoop = LoopKind & {
  enabled: boolean;
  paused: LoopPause | null;
  held: (LoopHold & { onboarding_pr_url: string | null }) | null;
};

/** Every loop with its switch read from the repository's raw settings. */
export function repoLoops(
  settings: unknown,
  repo: { onboarded: boolean; onboardingPrUrl: string | null },
): RepoLoop[] {
  return LOOP_KINDS.map((kind) => {
    const hold = loopHold(kind.key, settings, { onboarded: repo.onboarded });

    return {
      ...kind,
      enabled: loopSwitchedOn(kind.key, settings),
      paused: activePause(kind.key, settings),
      held: hold && { ...hold, onboarding_pr_url: repo.onboardingPrUrl },
    };
  });
}

function activePause(key: LoopKey, settings: unknown): LoopPause | null {
  const pause = loopPause(key, settings);

  return pauseActive(pause, new Date()) ? pause : null;
}
