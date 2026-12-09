// Binds the pack catch-up to lore-api as this process reaches it (composition root).
import { settings } from "../../outbound/queues.js";
import {
  postPackSync,
  postRepoPackSync,
  loreApiTarget,
  type LoreApiTarget,
} from "../../outbound/lore-api-client.js";
import { packSyncTick } from "./pack-sync-tick.js";
import { repoPackSyncSweep } from "./repo-pack-sync-sweep.js";

export const NO_LORE_API =
  "no LORE_API_URL configured: the pack sync runs in lore-api";

export async function runPackSyncTick(): Promise<string> {
  const target = loreApiTarget();

  return target
    ? packSyncTick(
        () => postPackSync(target),
        () => syncOnboardedRepos(target),
      )
    : NO_LORE_API;
}

async function syncOnboardedRepos(target: LoreApiTarget): Promise<string> {
  const repos = (await settings().onboardedRepos())
    .map((repo) => repo.full_name)
    .sort();

  return repoPackSyncSweep(repos, (repo) => postRepoPackSync(target, repo));
}
