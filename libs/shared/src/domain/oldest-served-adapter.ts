// The oldest @re-cinq/lore-mcp release lore-api still serves (specs/npx-install FR-033). The pull request that ends support for a release raises it.
export const OLDEST_SERVED_ADAPTER = "2.5.1";

export const OLDEST_ADAPTER_HEADER = "X-Lore-Oldest-Adapter";

const RELEASE = /^(\d+)\.(\d+)\.(\d+)$/;

/** True only for two X.Y.Z releases where `version` is the lower: 0.0.0-dev, which a checkout bakes, and any text that is no release are never below. */
export function isBelowOldestServed(version: string, oldest: string): boolean {
  const own = RELEASE.exec(version)?.slice(1).map(Number);
  const floor = RELEASE.exec(oldest)?.slice(1).map(Number);

  return own && floor ? firstDifference(own, floor) < 0 : false;
}

function firstDifference(left: number[], right: number[]): number {
  const index = left.findIndex((part, at) => part !== right[at]);

  return index < 0 ? 0 : left[index] - right[index];
}

/** The one line an adapter below the oldest served release answers every tool call with, and `lore-doctor` prints. */
export function adapterTooOldLine(version: string, oldest: string): string {
  return `Lore adapter ${version} is older than ${oldest}, the oldest release this server serves: run \`npx -y @re-cinq/lore-mcp@latest setup\`, or \`setup --local <checkout>\` from a checkout of Lore.`;
}
