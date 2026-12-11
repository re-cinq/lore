# Feature Specification: GET /api/repos/:owner/:repo/workflow-update

| Field      | Value                                                                              |
| ---------- | ---------------------------------------------------------------------------------- |
| Feature    | Where one repository's workflow update stands                                      |
| Status     | In Progress                                                                        |
| Created    | 2026-12-07                                                                         |
| Owner      | Platform Engineering                                                               |
| Route      | `GET /api/repos/:owner/:repo/workflow-update`                                      |
| Auth scope | `read`, and `write` on the repository                                              |
| Module     | `apps/lore-api/src/transport/routes/repos/workflow-update-status.ts` → `apps/lore-api/src/work/repo/workflow-update-status.ts` |

GET /api/repos/:owner/:repo/workflow-update answers what became of one repository's Lore workflow update: the pull request open for it, and the error its last run recorded.

## Problem Statement

The workflow update is run by the stations, started by the hourly `reconcile-repos` sweep or by a person's request ([`repo-workflow-update`](../repo-workflow-update/spec.md)). The person who pressed Update workflows is told only that the request was taken. The pull request the stations open is on GitHub, and a failure is in `lore.repos.last_error`, which only the admin report of repository moves serves. A person with `write` could see neither on the repository's overview.

## Interface

- **Method + path**: `GET /api/repos/{owner}/{repo}/workflow-update`
- **Auth**: bearer token with the `read` scope; a person also needs `write` on the repository at GitHub, the level of the request this is the status of. A token that is no person's session is served as on the other repository routes.
- **Response** `200`: `{pull_request: {number, url} | null, error: string | null}` (`RepoWorkflowUpdateStatus` in `openapi.json`).
- **Refusals**: `403` for a person without `write` on the repository.

## Behavior

- `pull_request` is the open pull request whose head is the branch `lore/identity-token-workflow` of the repository, by number and GitHub page, read on GitHub with the signed-in person's token; it is null when none is open. ([validated by answers the open pull request on the workflow branch, read on GitHub as the signed-in person @21568328](../../../apps/lore-api/src/transport/routes/repos/workflow-update-status.acceptance.test.ts#L105), [validated by answers no pull request and no error for a repository with neither @8ecca402](../../../apps/lore-api/src/transport/routes/repos/workflow-update-status.acceptance.test.ts#L141))
- A caller that is no person is answered the same pull request, read as Lore's App with the installation token of the repository's owner, on an install that holds the App's credentials and no `GITHUB_TOKEN`. ([validated by answers a caller that is no person the open pull request, read with the installation token of the repository's owner on an install that holds only the App's credentials @5997b5e2](../../../apps/lore-api/src/transport/routes/repos/workflow-update-status.acceptance.test.ts#L171))
- The branch is the one the stations open the pull request from. ([validated by names the branch the stations open the workflow pull request from @347a95f5](../../../apps/lore-api/src/work/repo/workflow-update-status.test.ts#L33))
- `error` is the text the workflow step recorded in the repository's `last_error`, without its `workflow: ` prefix and without the `Error: ` a stringified error starts with. ([validated by answers the error the workflow step recorded on the repository's row, without its prefix @b39bd320](../../../apps/lore-api/src/transport/routes/repos/workflow-update-status.acceptance.test.ts#L130), [validated by answers the text the workflow step recorded, without the step's prefix @d2c25ee7](../../../apps/lore-api/src/work/repo/workflow-update-status.test.ts#L9))
- `error` is null when the row holds no error or the error of another step (`webhook: `, `token: `, `secret: `), whose text this route never answers. ([validated by answers no error when the row's error is another step's @41770087](../../../apps/lore-api/src/transport/routes/repos/workflow-update-status.acceptance.test.ts#L150), [validated by answers nothing for the error of another step, or for a row with no error @99dc75e8](../../../apps/lore-api/src/work/repo/workflow-update-status.test.ts#L19))
- A GitHub read that is refused or fails answers `pull_request: null` with the recorded error, never a failed response. ([validated by answers no pull request, and still the recorded error, when GitHub cannot be read @6a12838b](../../../apps/lore-api/src/transport/routes/repos/workflow-update-status.acceptance.test.ts#L159))
- What GitHub lists is taken for a pull request only with a whole number and an `http` or `https` URL; anything else, a listing that is no list included, is a failed read and answers `pull_request: null`. ([validated by answers no pull request when what GitHub lists is not a pull request with a whole number and a web URL @7362d4a7](../../../apps/lore-api/src/transport/routes/repos/workflow-update-status.acceptance.test.ts#L204), [validated by takes a pull listing that is no list for a failed read: no pull request, and one warning @c2a0e4de](../../../apps/lore-api/src/transport/routes/repos/workflow-update-status.acceptance.test.ts#L226))
- Each failed pull request read logs one warning, `[workflow-update] <repo>: the open pull request could not be read (<GitHub answered N | the failure's class>)`, which carries no token and nothing GitHub or the failure said; a read that succeeds logs nothing. ([validated by warns once for a pull request read that failed, naming the repository and GitHub's status or the failure's class, and never the token or what GitHub or the failure said @5976e982](../../../apps/lore-api/src/transport/routes/repos/workflow-update-status.acceptance.test.ts#L248))
- A person with only read on the repository is refused with `403`, and neither the row's error nor GitHub's pull requests are read for them. ([validated by refuses a person with only read the workflow update's status with 403, reading neither the repository's recorded error nor its pull requests, while answering a person with write @de513049](../../../apps/lore-api/src/transport/http/route-levels.acceptance.test.ts#L1398))

## Out of Scope

- Whose the open pull request is: any open pull request with that head is answered. Whether the branch is Lore's own is the stations' to prove when they run the update (`specs/machine-callers-own-credentials` FR-678).
- A history of runs, and live updates: the answer is the state at the moment of the request.
