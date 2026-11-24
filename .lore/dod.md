# Definition of Done

> Access and credentials are recorded against a repository's GitHub numeric id, so a repository that takes another's name does not take its access.

**Strategy: `direct`** — `buildServer`, `/api/auth/callback`, `/api/auth/redeem`, `/api/repos`, `/api/floor/git-credential`, `/api/onboard`, and `registerRepoGuard` already exist as the real entry points for person access, credentials, and onboarding. The migration backfill module (`apps/lore-api/src/work/repo/repo-identity-backfill.ts`) does not exist yet and has no pre-existing seam to invoke without writing production code, so it is tracked as a facet for the implementation round to add, wire at boot, and link from FR-051.

## Done when these pass

- [x] **refuses person session access and floor git credentials when a different repository takes another's prior full_name** — a person signed in for repository id `1001` (`acme/app`) is refused `403` on the new `acme/app` (`2002`) and excluded from `GET /api/repos`, `POST /api/floor/git-credential` refuses when GitHub's `acme/renamed-target` id (`4004`) differs from `lore.repos.github_id` (`3003`), and stored CI tokens stay bound to numeric id (`FR-050`)
  `apps/lore-api/src/app/numeric-repo-identity.acceptance.test.ts`

- [x] **records github_id and owner_id on lore.repos when onboarding a repository** — `POST /api/onboard` fetches the repository's GitHub numeric `id` and `owner.id` and records them on `lore.repos` (`FR-051`)
  `apps/lore-api/src/app/numeric-repo-identity.acceptance.test.ts`

- [x] **refuses every caller when a repository row has no github_id until an operator resolves it** — person session, service token, and floor `git-credential` requests are all refused for a `lore.repos` row with `github_id = null` until an operator sets its unique `github_id` (`FR-052`)
  `apps/lore-api/src/app/numeric-repo-identity.acceptance.test.ts`

- [x] **refuses every caller when a repository row shares its github_id with another row until an operator resolves it** — person session, service token, stored CI token, and floor `git-credential` requests are all refused when two `lore.repos` rows share the same `github_id`, and resume once the conflict is resolved (`FR-053`)
  `apps/lore-api/src/app/numeric-repo-identity.acceptance.test.ts`

## Facets

- [ ] Add `apps/lore-api/src/work/repo/repo-identity-backfill.ts` (and wire it into `lore-api` boot) to backfill `lore.repos.github_id` and `owner_id` for existing rows by asking GitHub through the App installation, with unit/acceptance tests linked from `FR-051`
- [x] Update `apps/lore-api/src/work/repo/repo-onboard.ts` (`upsertRepo`) to resolve and store `github_id` and `owner_id` when onboarding or re-onboarding a repository
- [x] Record GitHub numeric repository ids on sign-in (`callback.ts`, `github-user-client.ts`, `redeem.ts`) and refresh (`session-repo-refresh.ts`), and resolve person `repoAllowed` / `readableReposOf` / `GET /api/repos` against `lore.repos.github_id` (`FR-050`)
- [x] `registerRepoGuard` takes an optional `identityRefused` check and refuses every authenticated caller with 403 when it says so (unit test `repo-guard-identity.test.ts`)
- [x] Write the SQL `identityRefused` (`work/repo/repo-identity-refused.ts`, row github_id NULL or shared with another row) and wire it in `build-server.ts` (unit test `repo-identity-refused.test.ts`)
- [x] (guard now checks identity after caller access, so a denied caller touches no repo table) Enforce the same identity refusal in `git-credential.ts` (floor git-credential, FR-052, FR-053), and refuse a stored CI token on such a row; (done: git-credential-identity.test.ts; person-side numeric-id checks stay under the FR-050 facet)
- [ ] Extend `apps/lore-api/src/work/auth/repo-access.test.ts` and update characterization expectations in `apps/lore-api/src/app/repo-identity.acceptance.test.ts` once numeric identity replaces name-only access

## Out of scope

- GitHub installation upgrade pre-flight check (`FR-143`, `FR-443`)
- GitHub App `repository_rename` / `repository_transfer` webhook handling outside existing onboarding/CI flows
- Person-level numeric identity and org-membership revocation (`FR-044`, `FR-045`, `FR-388`, `FR-389`, already implemented)
- [x] CI regression: identity check reads on the pool when it cannot check a client out (changelog tests build a pool with no `connect`)
- [x] Other integration tests seed lore.repos rows with no github_id and now meet the FR-052 refusal (repo-settings-auto-merge, proxy, repo-read-scoping, repo-mirror-absent): give their seeds a github_id if CI reds them

- [ ] Public-GitHub id check in git-credential is fail-open for private repos (`githubNamesAnotherId`): bind private repos through an installation-authenticated lookup once a mint-free path exists
- [x] CI regressions: sign-in/mint expectations carry the new `github_repo_ids` column, and the repo-move registry lists it as holding ids, not names
