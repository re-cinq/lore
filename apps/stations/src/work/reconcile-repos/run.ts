// Binds the reconciliation job to the ports this process holds (composition root).
import { settings } from "../../outbound/queues.js";
import {
  loreApiTarget,
  postReconcile,
} from "../utopia-backfill-tick/lore-api-backfill.js";
import { reconcileRepos } from "./reconcile-repos.js";

export const NO_LORE_API =
  "no LORE_API_URL configured: the repository moves run in lore-api";

export async function runReconcileRepos(): Promise<string> {
  const target = loreApiTarget();

  if (!target) {
    return NO_LORE_API;
  }

  return reconcileRepos({
    repos: async () =>
      (await settings().onboardedRepos()).map((repo) => repo.full_name).sort(),
    reconcile: (repo) => postReconcile(target, repo),
    log: (line) => console.log(`[reconcile-repos] ${line}`),
  });
}
