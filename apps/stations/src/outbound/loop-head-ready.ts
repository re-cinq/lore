// Port for judging whether a loop pull request's head is ready to merge, wired at process boot so the outbound loop check never reaches into the sweep that judges it.

export type HeadReadyReader = (
  repo: string,
  prNumber: number,
) => Promise<boolean>;

let reader: HeadReadyReader | null = null;

/** Wires how this process judges a loop pull request's head. */
export function useHeadReadyReader(next: HeadReadyReader | null): void {
  reader = next;
}

/** Whether the pull request's head is ready to merge; never ready while nothing is wired. */
export async function headReadyOfPull(
  repo: string,
  prNumber: number,
): Promise<boolean> {
  return (await reader?.(repo, prNumber)) ?? false;
}
