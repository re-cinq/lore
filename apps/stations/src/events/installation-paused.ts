import { settings } from "../outbound/queues.js";

/** FR-584: a repository is paused when it is stored but its organization's installation is suspended or uninstalled; a repository Lore does not store is not this gate's to refuse. */
export async function installationActive(repo: string): Promise<boolean> {
  const [stored, active] = await Promise.all([
    settings().allRepos(),
    settings().activeRepos(),
  ]);

  return !stored.includes(repo) || active.includes(repo);
}
