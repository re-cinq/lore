import { parsedSettings } from "./raw-settings.js";

const MAX_OPEN_PRS_CEILING = 100;
const DEFAULT_MAX_OPEN_PRS = 20;

export function isMaxOpenPrs(value: unknown): value is number {
  return (
    Number.isInteger(value) &&
    (value as number) >= 1 &&
    (value as number) <= MAX_OPEN_PRS_CEILING
  );
}

/** How many ticket pull requests of a repository may be open at once: `implementation_loop.max_open_prs`, 20 when absent, null, or not a whole number from 1 to 100. */
export function implementationLoopMaxOpenPrs(rawSettings: unknown): number {
  const block = (
    parsedSettings(rawSettings) as {
      implementation_loop?: { max_open_prs?: unknown };
    } | null
  )?.implementation_loop;

  return isMaxOpenPrs(block?.max_open_prs)
    ? block.max_open_prs
    : DEFAULT_MAX_OPEN_PRS;
}

/** The ticket work a repository holds open: each issue with an open ticket pull request or an open ticket run counts once, and a run that names no issue counts on its own, so a run that has not opened its pull request yet already counts. */
export function openTicketWork(
  prIssues: readonly number[],
  runIssues: readonly (number | null)[],
): number {
  const named = runIssues.filter((issue): issue is number => issue !== null);

  return (
    new Set([...prIssues, ...named]).size + (runIssues.length - named.length)
  );
}
