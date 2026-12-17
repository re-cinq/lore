// The floor's repository-secret calls as the routes use them.
import { floorClient } from "@re-cinq/lore-shared/floor/floor-client.js";
import type { RepoSecretsFloor } from "./repo-secrets.js";

/** The floor that holds the repositories' secrets, reached with Lore's service token. */
export function floorRepoSecrets(): RepoSecretsFloor {
  const { repositorySecrets } = floorClient();

  return {
    view: (repo) => repositorySecrets.get(repo),
    setKey: (repo, key, value) => repositorySecrets.setKey(repo, key, value),
    deleteKey: (repo, key) => repositorySecrets.deleteKey(repo, key),
  };
}
